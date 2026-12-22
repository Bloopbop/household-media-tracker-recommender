"""Browser test of episode tracking with hand-written sample data.

Three made-up series are added: one still airing (with a special, a season to
come and an episode that has not aired), one that has ended, and one TVmaze
does not list. The episode list is fetched from a stand-in for TVmaze. Its
lookup answers with the show itself: the real one answers with a redirect to
the show, which the browser follows (the device check covers that, since a test
browser does not route the redirected request). Episodes are checked
off for both people, for each person, and a season at a time, offline as well;
the daily refresh then picks up a new episode through TVmaze's list of changes,
and the backup is read to see what was stored.
"""
import base64, json, os, re, signal, sqlite3, subprocess, sys, tempfile, time
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import sync_playwright
from harness import CHROME, ROOT, build, dist

SHOTS = Path(sys.argv[1]); SHOTS.mkdir(exist_ok=True)
PORT = 4199; URL = f"http://localhost:{PORT}/"
CORS = {"access-control-allow-origin": "*"}
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")

# ---- TMDB: three series, found by search, each with an IMDb id
def tmdb_show(tmdb_id, name, imdb, status):
    return {"id": tmdb_id, "name": name, "original_name": name, "first_air_date": "2024-01-07", "last_air_date": "2025-02-09",
            "overview": "A made-up series.", "poster_path": f"/{tmdb_id}.png", "episode_run_time": [50], "genres": [{"name": "Drama"}],
            "vote_average": 8.0, "vote_count": 50, "original_language": "en", "origin_country": ["US"], "created_by": [{"name": "Cree Ator"}],
            "status": status, "number_of_seasons": 2, "number_of_episodes": 8, "credits": {"cast": []}, "keywords": {"results": []},
            "external_ids": {"imdb_id": imdb}, "recommendations": {"results": []}, "similar": {"results": []}, "watch/providers": {"results": {}}}

DETAILS = {202: tmdb_show(202, "Sample Show", "tt0000202", "Returning Series"),
           303: tmdb_show(303, "Short Show", "tt0000303", "Ended"),
           505: tmdb_show(505, "Unlisted Show", "tt0000505", "Ended")}
SEARCH = {"results": [{"media_type": "tv", "id": i, "name": d["name"], "first_air_date": "2024-01-07", "poster_path": f"/{i}.png", "popularity": 9}
                      for i, d in DETAILS.items()]}

# ---- TVmaze: the shows, their episodes, and what has changed
def ep(season, number, airdate, name, kind="regular"):
    return {"id": 70000 + season * 100 + (number or 0), "name": name, "season": season, "number": number, "type": kind,
            "airdate": airdate, "airtime": "21:00", "runtime": 50, "summary": "<p>A made-up episode.</p>"}

TV = {"calls": [], "extra": False, "updated": 1_700_000_000}
LOOKUP = {"tt0000202": 9001, "tt0000303": 9002}  # tt0000505 is not on TVmaze

def tv_show(show_id):
    if show_id == 9001:
        episodes = [ep(1, 1, "2024-01-07", "Pilot"), ep(1, 2, "2024-01-14", "Second Chances"), ep(1, 3, "2024-01-21", "Third Wheel"),
                    ep(1, 4, "2024-01-28", "Fourth Wall"), ep(1, None, "2024-02-04", "Behind the Scenes", "significant_special"),
                    ep(2, 1, "2025-02-02", "Return"), ep(2, 2, "2025-02-09", "Aftermath"), ep(2, 3, "2099-01-01", "Far Future")]
        if TV["extra"]:
            episodes.append(ep(2, 4, "2099-02-01", "New Arrival"))
        status, name, updated = "Running", "Sample Show", TV["updated"]
    elif show_id == 9002:
        episodes = [ep(1, 1, "2020-01-01", "One"), ep(1, 2, "2020-01-08", "Two")]
        status, name, updated = "Ended", "Short Show", 1_600_000_000
    else:
        return None
    return {"id": show_id, "url": f"https://www.tvmaze.com/shows/{show_id}/{name.lower().replace(' ', '-')}", "name": name, "type": "Scripted",
            "language": "English", "status": status, "premiered": "2024-01-07", "ended": None, "updated": updated,
            "externals": {"imdb": {9001: "tt0000202", 9002: "tt0000303"}[show_id]}, "_embedded": {"episodes": episodes}}

def mock(ctx):
    def j(route, body, status=200):
        route.fulfill(status=status, headers={**CORS, "content-type": "application/json"}, body=json.dumps(body))
    def tmdb(route):
        url = route.request.url
        if "/search/" in url: return j(route, SEARCH)
        if "/discover/" in url or "/trending/" in url: return j(route, {"results": []})
        for tmdb_id, body in DETAILS.items():
            if f"/tv/{tmdb_id}" in url: return j(route, body)
        return j(route, {"status_message": "not found"}, 404)
    def tvmaze(route):
        parsed = urlparse(route.request.url)
        TV["calls"].append(parsed.path + (f"?{parsed.query}" if parsed.query else ""))
        if parsed.path == "/lookup/shows":
            show_id = LOOKUP.get(parse_qs(parsed.query).get("imdb", [""])[0])
            if show_id is None: return j(route, {"name": "Not Found", "code": 0, "message": "", "status": 404}, 404)
            show = tv_show(show_id)
            return j(route, {k: v for k, v in show.items() if k != "_embedded"})  # what the browser gets after the redirect
        if parsed.path.startswith("/shows/"):
            show = tv_show(int(parsed.path.split("/")[2]))
            return j(route, show) if show else j(route, {"status": 404}, 404)
        if parsed.path == "/updates/shows":
            return j(route, {"9001": TV["updated"]} if TV["extra"] else {"12345": 1_700_000_000})
        return j(route, {}, 404)
    ctx.route("https://api.themoviedb.org/**", tmdb)
    ctx.route("https://www.omdbapi.com/**", lambda r: j(r, {"Response": "False", "Error": "Incorrect IMDb ID."}))
    ctx.route("https://api.tvmaze.com/**", tvmaze)
    ctx.route("https://image.tmdb.org/**", lambda r: r.fulfill(status=200, headers={**CORS, "content-type": "image/png"}, body=PNG))

results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok))); print(f"{'PASS' if ok else 'FAIL'}  {name}{('  — ' + detail) if detail else ''}")

def calls(prefix):
    return [c for c in TV["calls"] if c.startswith(prefix)]

server = subprocess.Popen(["npx", "vite", "preview", "--outDir", dist(), "--port", str(PORT), "--strictPort"],
                          cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
time.sleep(3)
try:
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(tempfile.mkdtemp(), executable_path=CHROME, headless=True,
                                                   viewport={"width": 390, "height": 844}, device_scale_factor=2, accept_downloads=True)
        mock(ctx)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)[:200]))
        page.on("console", lambda m: errors.append(m.text[:200]) if m.type == "error" and "probe" not in m.text
                and "ERR_INTERNET_DISCONNECTED" not in m.text and "404" not in m.text else None)

        # Helpers on the Episodes section of the open title page
        def section(): return page.locator("section:has(h2#episodes)")
        def settle(): page.wait_for_timeout(500)
        def next_text(): return " ".join(section().locator(".summary .next").inner_text().split())
        def progress_text(): return " ".join(section().locator(".summary p.small").inner_text().split())
        def row(name): return section().locator("label.episode", has_text=name)
        def is_checked(name): return row(name).locator("input").is_checked()
        def meta(name): return " ".join(row(name).locator(".meta").inner_text().split())
        def checking_for(name): section().locator(".who .chip", has_text=name).click(); settle()
        def season(number): return section().locator("details.season", has_text=f"Season {number}")
        def open_season(number):
            if not season(number).evaluate("e => e.open"): season(number).locator("summary").click()
        def add_series(name):
            page.click("nav >> text=Library"); page.click("a:has-text('Add')")
            page.fill("input[type=search]", "Show"); page.wait_for_selector("button.result")
            page.click(f"button.result:has-text('{name}')"); page.click("text=Want to watch"); page.click("text=Add to watchlist")
            page.wait_for_selector(f"h1:has-text('{name}')")

        page.goto(URL); page.wait_for_selector("nav.tabs")
        # The page must be under the service worker's control for the offline step.
        page.evaluate("navigator.serviceWorker.ready.then(() => true)"); page.reload(); page.wait_for_selector("nav.tabs")

        # ---- 1. Keys and names
        page.click("nav >> text=Settings")
        page.fill("input[type=password] >> nth=0", "sample-tmdb-key"); page.fill("input[type=password] >> nth=1", "sample-omdb-key")
        page.click("section:has(#services) form button[type=submit]"); page.wait_for_selector("section:has(#services) >> text=Saved")
        page.fill("text=First person >> xpath=.. >> input", "Alex"); page.fill("text=Second person >> xpath=.. >> input", "Sam")
        page.click("text=Save names"); page.wait_for_selector("text=Saved.")

        # ---- 2. A series still airing: the list is fetched when its IMDb id arrives
        add_series("Sample Show")
        page.wait_for_selector("section:has(h2#episodes) details.season", timeout=20000)
        check("list: two seasons from TVmaze", section().locator("details.season").count() == 2)
        check("list: regular episodes only, the special left out", section().locator("label.episode").count() == 7 and section().locator("text=Behind the Scenes").count() == 0)
        check("list: looked up once by IMDb id, then fetched once",
              calls("/lookup/shows?imdb=tt0000202") == ["/lookup/shows?imdb=tt0000202"] and calls("/shows/9001") == ["/shows/9001?embed[]=episodes"], str(TV["calls"]))
        check("list: names and air dates shown", "Pilot" in row("Pilot").inner_text() and "Jan" in meta("Pilot") and "2024" in meta("Pilot"), meta("Pilot"))
        credit = section().locator(".credit a")
        check("credit: TVmaze, linked, with its licence", credit.get_attribute("href") == "https://www.tvmaze.com/shows/9001/sample-show"
              and "CC BY-SA 4.0" in section().locator(".credit").inner_text())
        check("next: the first episode, nothing watched", next_text() == "Next S1 E1 · Pilot" and progress_text() == "0 of 6 aired episodes watched", f"{next_text()} | {progress_text()}")
        far = row("Far Future")  # in a season that is still closed, so its text is read as written
        check("list: an episode that has not aired cannot be checked off", far.locator("input").is_disabled() and "Airs" in far.locator(".meta").text_content(), far.locator(".meta").text_content())
        check("status: both on the watchlist before any check-off", page.locator("#status-A").input_value() == "watchlist" and page.locator("#status-B").input_value() == "watchlist")
        chips = section().locator(".who .chip")
        check("who: Both, Alex and Sam, each with text that differs from its background",
              [chips.nth(i).inner_text() for i in range(chips.count())] == ["Both", "Alex", "Sam"]
              and all(chips.nth(i).evaluate("e => getComputedStyle(e).color !== getComputedStyle(e).backgroundColor") for i in range(3)))
        page.screenshot(path=str(SHOTS / "episodes-1-list.png"), full_page=True)

        # ---- 3. Check off for both
        row("Pilot").click(); settle()
        check("both: next moves on and progress counts it", next_text() == "Next S1 E2 · Second Chances" and progress_text() == "1 of 6 aired episodes watched", f"{next_text()} | {progress_text()}")
        check("both: marked as watched together", is_checked("Pilot") and meta("Pilot").endswith("Together"), meta("Pilot"))
        check("both: both people are now Watching", page.locator("#status-A").input_value() == "watching" and page.locator("#status-B").input_value() == "watching")
        check("both: the title's own watch history stays empty", page.locator("ul.history li").count() == 0)

        # ---- 4. Each person on their own
        checking_for("Alex")
        check("Alex: sees the episode watched together as watched, and goes on to the next", is_checked("Pilot") and next_text() == "Next S1 E2 · Second Chances")
        row("Second Chances").click(); settle()
        check("Alex: an episode only Alex watched is labelled so", is_checked("Second Chances") and meta("Second Chances").endswith("Alex"), meta("Second Chances"))
        check("Alex: next is the third", next_text() == "Next S1 E3 · Third Wheel", next_text())
        checking_for("Both")
        check("both: an episode Alex watched alone is not watched together", not is_checked("Second Chances") and next_text() == "Next S1 E2 · Second Chances")
        checking_for("Sam")
        check("Sam: has watched the pilot, not the second", is_checked("Pilot") and not is_checked("Second Chances") and next_text() == "Next S1 E2 · Second Chances")
        checking_for("Alex")
        row("Pilot").click(); settle()
        check("Alex takes the pilot off: it becomes Sam's alone", not is_checked("Pilot") and meta("Pilot").endswith("Sam"), meta("Pilot"))
        checking_for("Sam")
        check("Sam: still watched it", is_checked("Pilot"))
        checking_for("Both")
        check("both: no longer together", not is_checked("Pilot"))
        row("Pilot").click(); settle()
        check("both: checked again together", is_checked("Pilot") and meta("Pilot").endswith("Together"), meta("Pilot"))

        # ---- 5. A whole season, and taking it off in two taps
        season1 = season(1)
        season1.get_by_role("button", name="Check off aired episodes").click(); settle()
        check("season: every aired episode checked", all(is_checked(n) for n in ("Pilot", "Second Chances", "Third Wheel", "Fourth Wall"))
              and "4 of 4 watched" in season1.locator("summary").inner_text())
        check("season: next is the first of season 2, which opens", next_text() == "Next S2 E1 · Return" and season(2).evaluate("e => e.open"), next_text())
        open_season(1)
        season1.get_by_role("button", name="Uncheck season").click()
        check("season: unchecking asks for a second tap", season1.get_by_role("button", name="Tap again to uncheck the season").count() == 1
              and is_checked("Third Wheel"))
        season1.get_by_role("button", name="Tap again to uncheck the season").click(); settle()
        check("season: unchecked", not any(is_checked(n) for n in ("Pilot", "Second Chances", "Third Wheel", "Fourth Wall"))
              and "0 of 4 watched" in season1.locator("summary").inner_text())
        season1.get_by_role("button", name="Check off aired episodes").click(); settle()
        page.screenshot(path=str(SHOTS / "episodes-2-checked.png"), full_page=True)

        # ---- 6. Offline: the list is there, and checking off still works
        ctx.set_offline(True); page.reload(); page.wait_for_selector("nav.tabs")
        page.click("nav >> text=Library"); page.wait_for_selector(".grid li")
        page.click(".grid li:has-text('Sample Show')"); page.wait_for_selector("section:has(h2#episodes) details.season", timeout=20000)
        check("offline: the list opens with no network", section().locator("label.episode").count() == 7 and next_text() == "Next S2 E1 · Return", next_text())
        check("offline: no update button", section().locator("button:has-text('Update episodes')").count() == 0)
        open_season(2)
        row("Return").click(); settle()
        check("offline: an episode can be checked off", is_checked("Return") and next_text() == "Next S2 E2 · Aftermath", next_text())
        ctx.set_offline(False); page.reload(); page.wait_for_selector("nav.tabs")

        # ---- 7. The daily refresh follows TVmaze's list of changes
        TV["extra"] = True; TV["updated"] += 100
        before = len(TV["calls"])
        page.click("nav >> text=Settings"); page.click("button:has-text('Refresh now')")
        page.wait_for_selector("p[role=status]:has-text('episode list updated')", timeout=30000)
        seen = TV["calls"][before:]
        check("refresh: TVmaze's changes read once, the airing show fetched again", seen.count("/updates/shows?since=day") == 1 and seen.count("/shows/9001?embed[]=episodes") == 1, str(seen))
        check("refresh: the summary counts it", "1 episode list updated" in page.inner_text("p[role=status]:has-text('episode list updated')"), page.inner_text("p[role=status]:has-text('episode list updated')"))
        page.click("nav >> text=Library"); page.click(".grid li:has-text('Sample Show')"); page.wait_for_selector("section:has(h2#episodes) details.season")
        check("refresh: the new episode is in the list, the check-offs kept", row("New Arrival").count() == 1 and is_checked("Return") and next_text() == "Next S2 E2 · Aftermath", next_text())

        # ---- 8. A series that has ended: every episode checked off
        add_series("Short Show")
        page.wait_for_selector("section:has(h2#episodes) details.season", timeout=20000)
        check("ended: two episodes, no sign of a next one", section().locator("label.episode").count() == 2 and next_text() == "Next S1 E1 · One", next_text())
        row("One").click(); settle(); row("Two").click(); settle()
        check("ended: every episode checked off is said so, with a way to mark it watched",
              "Every episode is checked off." in next_text() and section().get_by_role("button", name="Mark it watched and rate it").count() == 1, next_text())
        section().get_by_role("button", name="Mark it watched and rate it").click()
        page.wait_for_selector("form.watched", timeout=5000)
        check("ended: the watch form opens, with both of you ticked", page.locator("form.watched").count() == 1
              and page.locator("form.watched fieldset:has-text('Who watched') label.chip:has(input:checked)").inner_text().strip() == "Both")
        page.click("form.watched button:has-text('Cancel')")
        check("ended: still Watching until it is marked watched", page.locator("#status-A").input_value() == "watching")
        page.screenshot(path=str(SHOTS / "episodes-3-ended.png"), full_page=True)

        # ---- 9. A series TVmaze does not list
        add_series("Unlisted Show")
        page.wait_for_selector("text=TVmaze has no episode list for this series.", timeout=20000)
        check("unlisted: said so plainly, with the credit still shown", section().locator(".credit a").count() == 1)
        lookups = len(calls("/lookup/shows?imdb=tt0000505"))
        page.click("nav >> text=Library"); page.click(".grid li:has-text('Unlisted Show')"); page.wait_for_selector("text=TVmaze has no episode list for this series.")
        page.wait_for_timeout(800)
        check("unlisted: not asked again straight away", len(calls("/lookup/shows?imdb=tt0000505")) == lookups, str(calls("/lookup/shows?imdb=tt0000505")))

        # ---- 10. What was sent, and what was stored
        paths = TV["calls"]
        check("privacy: TVmaze was asked only for IMDb ids, show ids and changes",
              all(re.fullmatch(r"/lookup/shows\?imdb=tt\d+|/shows/\d+\?embed\[\]=episodes|/updates/shows\?since=(day|week|month)", c) for c in paths), str(paths))
        page.click("nav >> text=Settings"); page.click("text=Make a backup")
        with page.expect_download() as info: page.click("button:has-text('Save the file')")
        saved = Path(tempfile.mkdtemp()) / "backup.sqlite"; info.value.save_as(saved)
        db = sqlite3.connect(saved)
        sample = db.execute("SELECT id FROM title WHERE name = 'Sample Show'").fetchone()[0]
        events = db.execute("SELECT episode_id, participants FROM watch_event WHERE title_id = ? AND episode_id IS NOT NULL ORDER BY episode_id, participants", (sample,)).fetchall()
        check("stored: the check-offs are exactly what was left", events == [("s1e1", 2), ("s1e1", 3), ("s1e2", 1), ("s1e2", 3), ("s1e3", 3), ("s1e4", 3), ("s2e1", 3)], str(events))
        check("stored: episodes with their air dates, the special left out",
              db.execute("SELECT COUNT(*) FROM episode WHERE title_id = ?", (sample,)).fetchone()[0] == 8
              and db.execute("SELECT airdate FROM episode WHERE title_id = ? AND id = 's2e4'", (sample,)).fetchone()[0] == "2099-02-01")
        check("stored: episode check-offs are not title-level watches", db.execute("SELECT COUNT(*) FROM watch_event WHERE title_id = ? AND episode_id IS NULL", (sample,)).fetchone()[0] == 0)
        check("stored: TVmaze ids on the titles that have them",
              db.execute("SELECT name, tvmaze_id FROM title ORDER BY name").fetchall() == [("Sample Show", 9001), ("Short Show", 9002), ("Unlisted Show", None)])
        check("stored: the fetched TVmaze record stays out of the backup", db.execute("SELECT COUNT(*) FROM sqlite_schema WHERE name LIKE '%tvmaze%'").fetchone()[0] == 0)
        check("stored: both people Watching the series they checked off",
              db.execute("SELECT profile_id, status FROM title_state WHERE title_id = ? ORDER BY profile_id", (sample,)).fetchall() == [("A", "watching"), ("B", "watching")])
        db.close()

        # ---- 11. The Continue shelf on For you: a card per series, labelled with its name, the next episode and how far along
        def continue_row(who):
            page.click(f"button.mode:has-text('{who}')"); page.wait_for_timeout(700)
            return page.locator(".shelf-continue .title-card").evaluate_all("cards => cards.map((card) => card.getAttribute('aria-label'))")
        page.click("nav >> text=For you"); page.wait_for_selector("button.mode")
        together_row = continue_row("Together")
        check("continue: Together lists the series the two watch together, with the next episode and how far they are",
              together_row == ["Sample Show, next S2 E2, 5 of 6 watched"], str(together_row))
        card = page.locator(".shelf-continue .title-card >> nth=0")
        bar = card.evaluate("card => { const i = card.querySelector('.strip i'); return i && Math.round(100 * i.offsetWidth / card.offsetWidth); }")
        check("continue: the card shows the next episode and a bar of how far along", card.locator(".badge").inner_text() == "S2 E2" and bar == 83, f"{card.locator('.badge').inner_text()}; {bar}%")
        check("continue: a series that is caught up is left out", all(not label.startswith("Short Show") for label in together_row))
        continue_row("Together"); page.screenshot(path=str(SHOTS / "episodes-4-continue.png"))
        alex_row, sam_row = continue_row("Alex"), continue_row("Sam")
        check("continue: each person's row is empty while everything is watched together", alex_row == [] and sam_row == [] and page.locator(".shelf-continue").count() == 0, f"{alex_row} {sam_row}")
        page.screenshot(path=str(SHOTS / "episodes-5-continue-empty.png"))

        # Sam starts the unlisted series alone: it is Sam's, and has no episode list to say what is next
        page.click("nav >> text=Library"); page.click(".grid li:has-text('Unlisted Show')"); page.wait_for_selector("h1:has-text('Unlisted Show')")
        page.select_option("#status-B", "watching"); page.wait_for_timeout(400)
        page.click("nav >> text=For you"); page.wait_for_selector("button.mode")
        sam_row, alex_row, together_row = continue_row("Sam"), continue_row("Alex"), continue_row("Together")
        check("continue: a series Sam watches alone is in Sam's row, and not Alex's or Together's",
              sam_row == ["Unlisted Show"] and alex_row == [] and [label.split(", ")[0] for label in together_row] == ["Sample Show"], f"{sam_row} {alex_row} {together_row}")
        continue_row("Sam")
        page.screenshot(path=str(SHOTS / "episodes-6-continue-sam.png"))

        # Tapping a series opens it; checking the last aired episode off for both leaves nothing to continue
        page.click("button.mode:has-text('Together')"); page.wait_for_timeout(500)
        page.click(".shelf-continue .title-card[aria-label^='Sample Show']"); page.wait_for_selector("h1:has-text('Sample Show')")
        page.wait_for_selector("section:has(h2#episodes) details.season")
        check("continue: tapping a series opens its page", section().locator("label.episode").count() == 8)
        open_season(2); row("Aftermath").click(); settle()
        page.click("nav >> text=For you"); page.wait_for_selector("button.mode")
        together_row = continue_row("Together")
        check("continue: a series is dropped from the row once it is caught up", together_row == [] and page.locator(".shelf-continue").count() == 0, str(together_row))

        check("no page errors", not errors, "; ".join(errors))
        ctx.close()
finally:
    os.killpg(server.pid, signal.SIGTERM)

passed = sum(ok for _, ok in results)
print(f"\n{passed} of {len(results)} checks passed")
sys.exit(0 if passed == len(results) else 1)
