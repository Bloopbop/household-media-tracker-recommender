"""Browser test of phase 2, part 1, with hand-written sample data only.

A household of 60 rated films is restored from a backup made by the app and
filled in with sqlite3: 20 science-fiction films by one director, liked (9 to
10), 20 dramas, neutral (8 to 8.5), and 20 comedies, disliked (6 to 7.5),
plus a watchlist title and two vault recommendations. TMDB's scores favour the comedies, so only
the recommender's content and collaborative parts can rank correctly.

Covers: the library's records fetched again in the new shape; gathering the
pool (recommendations, discover, trending, services, vault seeds); details
for candidates; slates for Sam, Alex and Together with reasons, exploratory
places and a rewatch, their ranked places mixing the recommender's picks with
review scores' picks; the pick page with Why this?; streaming services;
the recommendation check and its copied text; opening offline; backups
without slates; reactions (Not tonight with undo, Want to watch, Not
interested, Seen it with a rating, from the list and from the pick page),
which leave the list, refill it, persist and reach the library; Picks
compared, including picks that stay on screen when the list changes; backups
keeping the signals; clearing cached data.

The monthly check-in runs on the first launch of the next month, and of the one after
(the browser's Date is moved, as with E2E_DATE): the card on For you, the pulse taps
and the satisfaction score they feed (one pick is watched and rated for that), Done
and Hide, the backup reminder, and what a backup keeps.

Nothing here may depend on the day it runs. The two rankings are mixed afresh
each day (which one goes first in each pair is a coin drawn from the date), and
Picks compared counts a pick as shown only once half of it has been on screen,
which on a phone is the first three picks of a list. So the test looks at
every pick of every list once (see_every_pick) and checks what the mix
guarantees on any day. E2E_DATE=YYYY-MM-DD runs it as if it were noon on that
day, to show that: the browser's Date and the household's records move, the
real clock does not.
"""
import json, os, re, signal, sqlite3, subprocess, sys, tempfile, time, uuid
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import sync_playwright
from harness import CHROME, ROOT, build, dist

SHOTS = Path(sys.argv[1]); SHOTS.mkdir(exist_ok=True)
DIST = dist()
PORT = 4199; URL = f"http://localhost:{PORT}/"
CORS = {"access-control-allow-origin": "*"}
PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000" "1f15c4890000000d49444154789c63f8cfc0f01f0005000201b5e0f2b70000000049454e44ae426082")

# The day the test pretends it is: today, or noon on E2E_DATE. The household's records are dated from NOW_MS,
# and the browser's Date is shifted to match. Only Date moves: timers and performance.now() stay real.
E2E_DATE = os.environ.get("E2E_DATE")
NOW_MS = int(datetime.fromisoformat(f"{E2E_DATE}T12:00:00").timestamp() * 1000) if E2E_DATE else int(time.time() * 1000)
SHIFT_DATE = """(() => {
  const Real = Date, offset = __OFFSET__;
  globalThis.Date = new Proxy(Real, {
    construct: (target, args) => (args.length ? new target(...args) : new target(Real.now() + offset)),
    apply: () => new Real(Real.now() + offset).toString(),
    get: (target, name, receiver) => (name === 'now' ? () => Real.now() + offset : Reflect.get(target, name, receiver)),
  });
})();"""

def movie(tmdb_id, genre, director, keywords, vote, recs=(), sims=(), offers=None, year=2005):
    return {"id": tmdb_id, "title": f"{genre[1]} {tmdb_id}", "original_title": f"{genre[1]} {tmdb_id}", "release_date": f"{year}-05-01",
            "overview": "A made-up film used only for testing.", "poster_path": f"/{tmdb_id}.png", "runtime": 104,
            "genres": [{"id": genre[0], "name": genre[1]}], "vote_average": vote, "vote_count": 600, "popularity": 10,
            "original_language": "en", "production_countries": [{"iso_3166_1": "US"}], "status": "Released",
            "credits": {"cast": [{"id": 9000 + tmdb_id, "name": f"Actor {tmdb_id}", "order": 0}],
                        "crew": [{"id": director[0], "name": director[1], "job": "Director"}]},
            "keywords": {"keywords": [{"id": k, "name": n} for k, n in keywords]},
            "external_ids": {"imdb_id": f"tt{tmdb_id:07d}"},
            "recommendations": {"results": [{"id": r, "media_type": "movie"} for r in recs]},
            "similar": {"results": [{"id": s} for s in sims]},
            "watch/providers": {"results": {"CA": offers} if offers else {}}}

SCIFI, COMEDY, DRAMA = (878, "Science Fiction"), (35, "Comedy"), (18, "Drama")
DEE, PAT, LEE, KIM = (1, "Dee Rector"), (2, "Pat Funny"), (3, "Lee Newcomer"), (4, "Kim Drama")
STREAM = {"flatrate": [{"provider_id": 8, "provider_name": "Stream Co", "logo_path": "/s.png"}]}
OTHER = {"flatrate": [{"provider_id": 9, "provider_name": "Other Co", "logo_path": "/o.png"}]}
RENT = {"rent": [{"provider_id": 3, "provider_name": "Rent Co", "logo_path": "/r.png"}]}

MOVIES = {}
for i in range(20):  # library: sci-fi liked, dramas neutral, comedies disliked; each recommends its neighbours
    MOVIES[100 + i] = movie(100 + i, SCIFI, DEE, [(10, "space"), (11, "starships"), (1000 + i, f"theme {i}")], 6.6,
                            recs=[100 + (i + k) % 20 for k in (1, 2, 3)] + list(range(400, 410)), sims=range(410, 415), offers=STREAM)
    MOVIES[300 + i] = movie(300 + i, DRAMA, KIM, [(30, "family"), (3000 + i, f"loss {i}")], 7.2,
                            recs=[300 + (i + k) % 20 for k in (1, 2)] + list(range(600, 605)), offers=OTHER)
    MOVIES[200 + i] = movie(200 + i, COMEDY, PAT, [(20, "pratfall"), (21, "office"), (2000 + i, f"gag {i}")], 7.8,
                            recs=[200 + (i + k) % 20 for k in (1, 2)] + list(range(500, 510)), offers=RENT)
MYSTERY = (9648, "Mystery")
for i in range(30):  # pool
    if 25 <= i < 30:  # new mysteries by the liked director, with few votes: exploratory
        m = movie(400 + i, MYSTERY, DEE, [(10, "space"), (11, "starships"), (4000 + i, f"idea {i}")], 6.4, offers=STREAM, year=2025)
        m["genres"].append({"id": 878, "name": "Science Fiction"})
        MOVIES[400 + i] = m
    else:
        MOVIES[400 + i] = movie(400 + i, SCIFI, DEE if i < 20 else LEE, [(10, "space"), (4000 + i, f"idea {i}")], 6.5, offers=STREAM, year=2015)
    MOVIES[500 + i] = movie(500 + i, COMEDY, PAT, [(20, "pratfall"), (5000 + i, f"joke {i}")], 8.0, offers=RENT, year=2015)
for i in range(20):
    MOVIES[600 + i] = movie(600 + i, DRAMA, KIM, [(30, "family"), (6000 + i, f"tear {i}")], 7.2, offers=OTHER, year=2015)
ACTION, ACE = (28, "Action"), (5, "Ace Explosion")
for i in range(30):  # popular titles, chosen without the household's taste
    MOVIES[800 + i] = movie(800 + i, ACTION, ACE, [(80, "chase"), (8000 + i, f"stunt {i}")], 7.5, offers=OTHER, year=2024)
MOVIES[650] = movie(650, SCIFI, DEE, [(10, "space"), (11, "starships")], 7.0, offers=STREAM, year=2016)   # on both watchlists
MOVIES[700] = movie(700, DRAMA, KIM, [(30, "family")], 7.4, offers=OTHER, year=2014)                        # vault recommendation
MOVIES[701] = movie(701, SCIFI, LEE, [(10, "space")], 7.1, offers=STREAM, year=2014)                       # vault recommendation

calls = {"discover": [], "omdb": [], "details": 0, "providers": 0, "trending": 0}

def discover(params):
    if "with_watch_providers" in params: return list(range(600, 620))
    if params.get("with_genres") == "878": return list(range(420, 430))
    if params.get("with_keywords") == "10": return list(range(415, 430))
    if params.get("with_people") == "1": return list(range(400, 420))
    if params.get("sort_by") == "popularity.desc" and params.get("page") == "1": return list(range(800, 830))
    return []

TRENDING = list(range(500, 520)) + list(range(600, 605))

def mock(ctx):
    def j(route, body, status=200):
        route.fulfill(status=status, headers={**CORS, "content-type": "application/json"}, body=json.dumps(body))
    def tmdb(route):
        url = urlparse(route.request.url); path = url.path.replace("/3", "", 1); params = {k: v[0] for k, v in parse_qs(url.query).items()}
        if path.startswith("/discover/"):
            calls["discover"].append((path, params))
            ids = discover(params) if path.endswith("/movie") else []
            return j(route, {"results": [{"id": i, "title": MOVIES[i]["title"], "release_date": MOVIES[i]["release_date"], "poster_path": MOVIES[i]["poster_path"]} for i in ids]})
        if path == "/trending/all/week":
            calls["trending"] += 1
            return j(route, {"results": [{"id": i, "media_type": "movie", "title": MOVIES[i]["title"]} for i in TRENDING] + [{"id": 1, "media_type": "person", "name": "Someone"}]})
        if path.startswith("/watch/providers/"):
            calls["providers"] += 1
            return j(route, {"results": [{"provider_id": 8, "provider_name": "Stream Co", "logo_path": "/s.png", "display_priorities": {"CA": 1}},
                                         {"provider_id": 9, "provider_name": "Other Co", "logo_path": "/o.png", "display_priorities": {"CA": 2}}]})
        m = re.match(r"^/movie/(\d+)$", path)
        if m and int(m.group(1)) in MOVIES:
            calls["details"] += 1
            return j(route, MOVIES[int(m.group(1))])
        return j(route, {"status_message": "not found"}, 404)
    def omdb(route):
        imdb = parse_qs(urlparse(route.request.url).query).get("i", [""])[0]; calls["omdb"].append(imdb)
        n = int(imdb[2:]) if imdb[2:].isdigit() else 0
        votes = "300" if 425 <= n < 430 else "50,000"   # a few new titles with few votes stay cold
        j(route, {"Response": "True", "imdbRating": "7.0", "imdbVotes": votes, "Metascore": "70",
                  "Ratings": [{"Source": "Internet Movie Database", "Value": "7.0/10"}, {"Source": "Rotten Tomatoes", "Value": "80%"}]})
    ctx.route("https://api.themoviedb.org/**", tmdb)
    ctx.route("https://www.omdbapi.com/**", omdb)
    ctx.route("https://api.tvmaze.com/**", lambda r: j(r, {}))
    ctx.route("https://image.tmdb.org/**", lambda r: r.fulfill(status=200, headers={**CORS, "content-type": "image/png"}, body=PNG))

def household(path):
    """Fills an empty backup made by the app with the sample household."""
    db = sqlite3.connect(path); now = NOW_MS
    def title(tmdb_id, score=None, rewatch_a=False, status="watched"):
        tid = str(uuid.uuid4())
        db.execute("INSERT INTO title (id, kind, name, year, tmdb_id, source, created_at, updated_at) VALUES (?, 'movie', ?, 2005, ?, 'vault', ?, ?)",
                   (tid, MOVIES[tmdb_id]["title"], tmdb_id, now, now))
        if score is not None:
            db.execute("INSERT INTO rating (rater, title_id, score, rated_at, source) VALUES ('US', ?, ?, ?, 'vault')", (tid, score, now))
        for person in ("A", "B"):
            db.execute("INSERT INTO title_state (profile_id, title_id, status, would_rewatch, updated_at) VALUES (?, ?, ?, ?, ?)",
                       (person, tid, status, 1 if (rewatch_a and person == "A") else 0, now))
        if status == "watched":
            db.execute("INSERT INTO watch_event (id, title_id, participants, completion, is_rewatch, source, created_at) VALUES (?, ?, 3, 1, 0, 'vault', ?)",
                       (str(uuid.uuid4()), tid, now))
    for i in range(20):
        title(100 + i, (9, 9.5, 10)[i % 3], rewatch_a=i < 3)
        title(300 + i, (8, 8.5)[i % 2])
        title(200 + i, (6, 7, 7.5)[i % 3])
    title(650, status="watchlist")
    for seed in (700, 701):
        db.execute("INSERT INTO pool_seed (id, kind, name, year, tmdb_id, tmdb_checked_at, source, added_at) VALUES (?, 'movie', ?, 2014, ?, ?, 'vault', ?)",
                   (str(uuid.uuid4()), MOVIES[seed]["title"], seed, now, now))
    db.commit(); db.close()

results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok))); print(f"{'PASS' if ok else 'FAIL'}  {name}{('  — ' + detail) if detail else ''}", flush=True)

def wait_idle(page, timeout=240):
    """Waits for the background work to finish (no status line in Settings)."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        if page.evaluate("document.querySelector('[aria-live=polite]') === null"): return True
        page.wait_for_timeout(1000)
    return False

# The picks on For you's shelves (Tonight, Up next, More picks), in the slate's order: each is a title card in an ordered
# row. Continue's row is a list of its own (ul). A pick's details and reactions show under its shelf once its card is tapped.
PICKS = "ol.row li"
CARDS = "ol.row .title-card"

def see_every_pick(page):
    """Brings each pick's card into view, one at a time, then puts the page and every shelf back at the start.

    A pick counts as shown once half its card has been on screen, and a phone shows about three cards of a shelf at a
    time. Without this, Picks compared would count only what the test happened to scroll past.
    """
    for i in range(page.locator(PICKS).count()):
        page.locator(PICKS).nth(i).scroll_into_view_if_needed(); page.wait_for_timeout(250)
    page.evaluate("window.scrollTo(0, 0); document.querySelectorAll('ol.row').forEach((row) => (row.scrollLeft = 0))")
    page.wait_for_timeout(900)   # impressions are saved half a second after they happen

def pick_names(page):
    """The picks' names, in the slate's order, from their cards' labels."""
    return page.locator(CARDS).evaluate_all("cards => cards.map((card) => card.getAttribute('aria-label'))")

def open_pick(page, name):
    """Opens a pick under its shelf with a tap on its card, unless it is the one open, and returns the open pick."""
    card = page.locator(f"{CARDS}[aria-label={json.dumps(name)}]")
    if card.get_attribute("aria-expanded") != "true": card.click()
    page.wait_for_selector(f"#open-pick h3:text-is({json.dumps(name)})")
    return page.locator("#open-pick")

def read_pick(page, name):
    """What the open pick says: its meta line, its reason and its tags."""
    panel = open_pick(page, name)
    return {"name": name, "meta": panel.locator(".meta").inner_text(), "reason": panel.locator(".reason").inner_text(),
            "tags": panel.locator(".tag").all_inner_texts()}

def read_picks(page, until=None):
    """Opens each pick in turn and reads it; with until, stops once that many picks pass it."""
    read, kept = [], 0
    for name in pick_names(page):
        read.append(read_pick(page, name))
        if until is not None:
            kept += until[1](read[-1])
            if kept >= until[0]: break
    return read

def not_rewatch(pick): return "Rewatch" not in pick["tags"]

def shown_counts(text):
    """Titles shown per ranking, from the Picks compared text: {"All" | "A" | "B" | "US": (recommender, review scores, exploratory)}."""
    return {part: (int(m), int(r), int(e)) for part, m, r, e in
            re.findall(r"^(All|A|B|US): recommender shown (\d+).*?\| reviews shown (\d+).*?\| exploratory shown (\d+)", text, re.M)}

# Trigger 5's targets, as the check-in shows its numbers: fewer than 15% of the candidates shown, or more than 40% of
# the picks in one genre, calls for more variety; more than 40% of the candidates shown calls for less.
def shown_share(line):
    """The share of the candidates shown, from "12% (120 of 1,000)", or None."""
    counts = re.fullmatch(r"\d+% \((\d+) of ([\d,]+)\)", line)
    return int(counts.group(1)) / int(counts.group(2).replace(",", "")) if counts else None

def genre_narrows(line):
    """Whether the most-shown genre, from "45% Drama", is over 40%: [False, True] at 40%, which may be just over or under."""
    genre = re.fullmatch(r"(\d+)% .+", line)
    if genre is None: return [False]
    return [False, True] if genre.group(1) == "40" else [int(genre.group(1)) > 40]

def push(few, many, narrow):
    """-1 for more variety, 1 for less, 0 when the numbers are on target or pull both ways."""
    if many and narrow: return 0
    return -1 if few or narrow else (1 if many else 0)

def variety_ways(shown_line, genre_line):
    """Which ways a review's numbers may push the relevance weight."""
    part = shown_share(shown_line)
    few, many = part is not None and part < 0.15, part is not None and part > 0.40
    return {push(few, many, narrow) for narrow in genre_narrows(genre_line)}

def weights_after(ways, earlier_ways, earlier_moved, before):
    """The weights trigger 5 may leave: a step the way this month and the month before both push, unless the month before
    moved it already, kept within 0.50 to 0.90."""
    return {round(min(0.9, max(0.5, before + 0.1 * way)), 2) if way != 0 and earlier == way and not earlier_moved else before
            for way in ways for earlier in earlier_ways}

server = subprocess.Popen(["npx", "vite", "preview", "--outDir", DIST, "--port", str(PORT), "--strictPort"],
                          cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
time.sleep(3)
profile = tempfile.mkdtemp()
try:
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(profile, executable_path=CHROME, headless=True,
                                                   viewport={"width": 390, "height": 844}, device_scale_factor=2, accept_downloads=True)
        mock(ctx)
        if E2E_DATE: ctx.add_init_script(SHIFT_DATE.replace("__OFFSET__", str(NOW_MS - int(time.time() * 1000))))
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)[:300]))

        # ---- 1. Opens on For you; keys and names; an empty backup to fill
        page.goto(URL); page.wait_for_selector("h1:has-text('For you')")
        check("launch: opens on For you", page.url.endswith("/") or "recommend" in page.url, page.url)
        page.click("nav >> text=Settings")
        page.fill("text=First person >> xpath=.. >> input", "Sam"); page.fill("text=Second person >> xpath=.. >> input", "Alex")
        page.click("text=Save names"); page.wait_for_selector("text=Saved.")
        page.fill("input[type=password] >> nth=0", "sample-tmdb-key"); page.fill("input[type=password] >> nth=1", "sample-omdb-key")
        page.fill("label.short input", "CA")
        page.click("section:has(#services) form button[type=submit]"); page.wait_for_selector("section:has(#services) >> text=Saved")
        page.click("text=Make a backup")
        with page.expect_download() as info: page.click("button:has-text('Save the file')")
        backup = Path(tempfile.mkdtemp()) / "household.sqlite"; info.value.save_as(backup)
        household(backup)

        # ---- 2. Restore the sample household; fetch its records; gather candidates
        page.set_input_files("section:has(#backup) input[type=file]", str(backup))
        page.click("button:has-text('Restore')"); page.click("text=Tap again")
        page.wait_for_selector("text=Restored 61 titles.")
        page.click("text=Refresh now"); page.wait_for_selector("text=/titles? updated/", timeout=120000)
        check("refresh: library records fetched in the new shape", calls["details"] >= 61, f"{calls['details']} detail calls")
        page.click("text=Gather candidates now")
        page.wait_for_timeout(1500)
        check("pool: background work finishes", wait_idle(page))
        status = page.inner_text("section:has(#recommendations)")
        gathered = re.search(r"([\d,]+) candidates gathered, ([\d,]+) with details", status)
        check("pool: candidates gathered with details", gathered and int(gathered.group(1).replace(",", "")) >= 80 and gathered.group(1) == gathered.group(2), gathered.group(0) if gathered else status[:200])
        check("pool: popular titles searched without taste", any(q[1].get("sort_by") == "popularity.desc" and "with_watch_providers" not in q[1] for q in calls["discover"]))
        check("pool: discover searched the liked genre, keyword and director", any(q[1].get("with_genres") == "878" for q in calls["discover"])
              and any(q[1].get("with_keywords") == "10" for q in calls["discover"]) and any(q[1].get("with_people") == "1" for q in calls["discover"]))
        check("pool: no discover search for the disliked genre", not any(q[1].get("with_genres") == "35" for q in calls["discover"]))
        check("pool: trending fetched", calls["trending"] >= 1)
        check("omdb: review scores for top candidates", any(c.startswith("tt00004") for c in calls["omdb"]), f"{len(calls['omdb'])} OMDb calls")

        # ---- 3. For you
        page.click("nav >> text=For you"); page.wait_for_selector(PICKS)
        page.click("button.mode:has-text('Together')"); page.wait_for_timeout(500)
        shelves = page.locator("section.shelf:has(ol.row)").evaluate_all(
            "shelves => shelves.map((shelf) => [shelf.querySelector('h2').firstChild.textContent.trim(), shelf.querySelectorAll('li').length])")
        check("together: the picks on Tonight (5), Up next (7) and More picks (8)", shelves == [["Tonight", 5], ["Up next", 7], ["More picks", 8]], str(shelves))
        names = pick_names(page)
        check("together: Tonight's first pick is open to begin with", page.locator("#open-pick h3").inner_text() == names[0]
              and page.get_attribute(f"{CARDS} >> nth=0", "aria-expanded") == "true", page.locator("#open-pick h3").inner_text())
        check("together: four reactions under the open pick", page.locator("#open-pick .reactions button").count() == 4)
        page.screenshot(path=str(SHOTS / "p2-for-you-together.png"), full_page=True)
        details = read_picks(page)
        reasons = [d["reason"] for d in details]
        check("together: 20 picks", len(names) == 20, str(len(names)))
        # The ranked places alternate between the recommender (science fiction first) and review scores alone (comedies first).
        check("together: science fiction in the first two places", any(n.startswith("Science Fiction 4") for n in names[:2]), ", ".join(names[:2]))
        check("together: the liked taste holds its share of the top places", sum(n.startswith("Science Fiction 4") for n in names[:9]) >= 3
              and sum(n.startswith("Comedy") for n in names[:9]) <= 5, ", ".join(names[:9]))
        check("together: no watched title shown", not any(re.match(r"(Science Fiction|Comedy|Drama) (1|2|3)\d\d$", n) for n in names))
        check("together: reasons name a liked title or the liked director", sum(bool(re.search(r"Science Fiction 1\d\d|Dee Rector", r)) for r in reasons) >= 10, reasons[0])
        check("together: every reason within 140 characters", all(len(r) <= 140 for r in reasons))
        exploratory = [i + 1 for i, d in enumerate(details) if "Exploratory" in d["tags"]]
        check("together: exploratory picks at 5, 10, 15, 20", exploratory == [5, 10, 15, 20], str(exploratory))
        flagged = page.locator(CARDS).evaluate_all("cards => cards.flatMap((card, i) => card.querySelector('.flag') ? [i + 1] : [])")
        check("together: the exploratory picks' cards are flagged, and only theirs", flagged == exploratory, str(flagged))
        check("together: exploratory picks are the new mysteries", all(names[i - 1].startswith("Mystery 42") for i in exploratory), ", ".join(names[i - 1] for i in exploratory))
        first_sf = next(i for i, n in enumerate(names) if n.startswith("Science Fiction 4"))
        check("together: availability shown", "On Stream Co" in details[first_sf]["meta"], details[first_sf]["meta"])
        check("together: no badge on a card for a title on the household's services", page.locator(f"{CARDS} >> nth={first_sf}").locator(".badge").count() == 0)
        page.screenshot(path=str(SHOTS / "p2-for-you-open.png"), full_page=True)
        see_every_pick(page)
        # Sam's list keeps some of Together's rows (the best-reviewed comedies are in both). Tag Together's rows, switch without
        # scrolling, and note which picks fully on screen are kept rows: Picks compared must count them like the new rows.
        page.evaluate("document.querySelectorAll('ol.row li').forEach((li) => (li.dataset.kept = 'yes'))")
        page.click("button.mode:has-text('Sam')"); page.wait_for_timeout(500)
        in_view = page.evaluate("""[...document.querySelectorAll('ol.row li')]
            .filter((li) => { const r = li.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; })
            .map((li) => li.dataset.kept === 'yes')""")
        page.wait_for_timeout(900)   # impressions are saved half a second after they happen
        page.click("nav >> text=Settings"); page.click("text=Picks compared"); page.wait_for_selector("pre.results")
        so_far = shown_counts(page.inner_text("pre.results"))
        counted_for_sam = sum(so_far.get("A", (0, 0, 0)))
        check("compare: a pick that stays on screen when the list changes is counted", sum(in_view) >= 1 and len(in_view) >= 2 and counted_for_sam >= len(in_view),
              f"{len(in_view)} picks fully on screen in Sam's list, {sum(in_view)} of them kept from Together's; Picks compared counts {counted_for_sam} for Sam")
        page.click("nav >> text=For you"); page.wait_for_selector(PICKS)
        sam_rewatch = [d for d in read_picks(page) if not not_rewatch(d)]
        check("sam: at most two rewatches, from Sam's would-rewatch flags", 1 <= len(sam_rewatch) <= 2 and all("You've seen this and would watch it again." in d["reason"] for d in sam_rewatch), str(len(sam_rewatch)))
        rewatch = sam_rewatch[0]["name"]
        check("sam: a rewatch has no Seen it", "Seen it" not in open_pick(page, rewatch).locator(".reactions").inner_text(), open_pick(page, rewatch).locator(".reactions").inner_text())
        see_every_pick(page)
        page.click("button.mode:has-text('Alex')"); page.wait_for_timeout(500)
        check("alex: no rewatch (Alex flagged none)", all(not_rewatch(d) for d in read_picks(page)))
        see_every_pick(page)
        page.click("button.mode:has-text('Together')"); page.wait_for_timeout(300)

        # ---- 4. Pick page and Why this?
        open_pick(page, names[first_sf]).locator("a.details").click(); page.wait_for_selector("h2#why")
        check("pick: Why this? shows the parts", page.locator(".parts li").count() == 4 and page.locator(".bar").count() >= 2)
        check("pick: partner part off", page.locator("text=Off until you each have 30 ratings of your own.").count() == 1)
        evidence = page.inner_text(".evidence")
        check("pick: evidence names a liked title and TMDB's list", "Most like" in evidence and "TMDB recommends it alongside" in evidence, evidence[:160])
        check("pick: where to watch with credit", page.locator("text=Availability data from JustWatch").count() == 1 and page.locator(".providers >> text=Stream Co").count() == 1)
        check("pick: TMDB credit", page.locator("text=Title details from TMDB").count() == 1)
        page.screenshot(path=str(SHOTS / "p2-pick.png"), full_page=True)
        page.click("text=← Back"); page.wait_for_selector(PICKS)

        # ---- 5. Streaming services: Settings lists the ones chosen, and choosing them has a page of its own
        page.click("nav >> text=Settings"); page.wait_for_selector("text=Choose services")
        summary = " ".join(page.inner_text("section:has(h2#recommendations) .panel >> nth=0").split())
        check("services: Settings says none are chosen, with no list of every service", "None chosen, so any streaming service counts." in summary
              and page.locator("label.service").count() == 0, summary)
        page.click("text=Choose services"); page.wait_for_selector("h1:has-text('Streaming services')")
        check("services: the page has its own address, under Settings", page.url.endswith("#/settings/services")
              and page.get_attribute("nav.tabs a:has-text('Settings')", "aria-current") == "page", page.url)
        page.click("text=Load the services for CA")
        page.wait_for_selector("label.service:has-text('Stream Co')")
        page.check("label.service:has-text('Other Co') input"); page.click("text=Save services")
        page.wait_for_selector("text=/Saved. Picks on these services/")
        page.screenshot(path=str(SHOTS / "p2-services.png"), full_page=True)
        page.click("text=← Settings"); page.wait_for_selector("section:has(h2#recommendations) ul.chosen")
        chosen = page.locator("section:has(h2#recommendations) ul.chosen li").all_inner_texts()
        check("services: back in Settings, only the service chosen is listed", [c.strip() for c in chosen] == ["Other Co"], str(chosen))
        page.locator("section:has(h2#recommendations)").screenshot(path=str(SHOTS / "p2-services-settings.png"))
        page.wait_for_timeout(1500); wait_idle(page)
        check("services: discover by service in the region", any("with_watch_providers" in q[1] and q[1].get("watch_region") == "CA" for q in calls["discover"]))
        page.click("nav >> text=For you"); page.wait_for_selector(PICKS)
        elsewhere = [d for d in read_picks(page) if "which you don't have" in d["meta"]]
        check("services: Stream Co titles now marked as not yours", len(elsewhere) >= 1)
        badges = [page.locator(f"{CARDS}[aria-label={json.dumps(d['name'])}] .badge").inner_text() for d in elsewhere]
        check("services: their cards say Elsewhere", badges and all(b == "Elsewhere" for b in badges), str(badges))

        # ---- 6. Offline: picks open from storage, quickly
        ctx.set_offline(True); page.goto(URL); page.wait_for_selector(PICKS, timeout=20000)
        check("offline: picks shown from storage", page.locator(PICKS).count() == 20)

        # ---- 7. Recommendation check (works offline too)
        page.click("nav >> text=Settings"); page.click("text=Recommendation check")
        page.click("button:has-text('Run the check')"); page.wait_for_selector("pre.results", timeout=60000)
        text = page.inner_text("pre.results")
        lifts = [float(x.replace("−", "-")) for x in re.findall(r"vs neutral \(\d+\): .*?lift ([+−]\d\.\d\d)", text)]
        check("check: results for Sam, Alex and Together", text.count("rated 60") == 3, text.splitlines()[3][:160] if len(text.splitlines()) > 3 else text)
        check("check: recommender beats scores alone", len(lifts) == 3 and all(l >= 0.05 for l in lifts), str(lifts))
        check("check: gate passes, picks quick to show", "lift 0.05+ in every mode pass" in text and "picks under 1.5 s pass" in text, text.splitlines()[-1])
        check("check: diagnostics reported", "among rated:" in text and "vs pool (" in text and "means fav/other/neutral/pool" in text)
        check("check: numbers only, no titles", "Science Fiction" not in text and "Comedy" not in text and "Dee Rector" not in text)
        print(text, flush=True)
        page.screenshot(path=str(SHOTS / "p2-check.png"), full_page=True)
        ctx.set_offline(False); page.goto(URL); page.wait_for_selector(PICKS, timeout=20000)

        # ---- 7b. Whose phone this is: For you shows that person's picks and Together, and not the other person's
        page.click("button.mode:has-text('Alex')"); page.wait_for_timeout(300)   # the last picks shown are ones the phone will hide
        tabs = page.locator("button.mode").all_inner_texts()
        check("phone: a phone both use shows both people and Together", tabs == ["Sam", "Alex", "Together"], str(tabs))
        page.click("nav >> text=Settings"); page.wait_for_selector("#phone-both")
        check("phone: a phone is both people's until someone chooses", page.is_checked("#phone-both") and not page.is_checked("#phone-A"))
        page.check("#phone-A"); page.wait_for_selector("text=For you shows Sam's picks and Together.")
        page.locator("section:has(h2#people)").screenshot(path=str(SHOTS / "p2-phone.png"))
        page.click("nav >> text=For you"); page.wait_for_selector(PICKS)
        tabs = page.locator("button.mode").all_inner_texts()
        check("phone: Sam's phone shows Sam's picks and Together, and opens on Sam's in place of Alex's",
              tabs == ["Sam", "Together"] and page.get_attribute("button.mode:has-text('Sam')", "aria-pressed") == "true", str(tabs))
        page.reload(); page.wait_for_selector(PICKS); page.wait_for_timeout(300)
        tabs = page.locator("button.mode").all_inner_texts()
        check("phone: it stays after reopening", tabs == ["Sam", "Together"], str(tabs))

        # ---- 8. Backups leave slates out; clearing cached data clears them
        page.click("nav >> text=Settings"); page.click("text=Make a backup")
        with page.expect_download() as info: page.click("button:has-text('Save the file')")
        saved = Path(tempfile.mkdtemp()) / "b.sqlite"; info.value.save_as(saved)
        db = sqlite3.connect(saved)
        check("backup: no slates, household kept", db.execute("SELECT COUNT(*) FROM slate").fetchone()[0] == 0 and db.execute("SELECT COUNT(*) FROM rating").fetchone()[0] == 60)
        check("backup: device-only last mode and whose phone it is left out",
              db.execute("SELECT COUNT(*) FROM settings WHERE key IN ('rec_mode', 'phone_person')").fetchone()[0] == 0)
        db.close()
        page.check("#phone-both"); page.wait_for_selector("text=For you shows both people’s picks and Together.")
        page.click("nav >> text=For you"); page.wait_for_selector(PICKS)
        tabs = page.locator("button.mode").all_inner_texts()
        check("phone: back to both people's, For you shows all three again", tabs == ["Sam", "Alex", "Together"], str(tabs))
        # ---- 9. Reactions: one tap, the pick leaves and the list refills
        page.click("nav >> text=For you"); page.wait_for_selector(PICKS)
        page.click("button.mode:has-text('Together')"); page.wait_for_timeout(600)
        def names_now(): return pick_names(page)
        def row(name): return open_pick(page, name)
        def open_name(): return page.locator("#open-pick h3").inner_text() if page.locator("#open-pick").count() else None
        before = names_now()
        row(before[0]).locator("button:has-text('Not tonight')").click()
        page.wait_for_selector(".done:has-text('Hidden for 14 days')"); page.wait_for_timeout(400)
        after = names_now()
        check("react: Not tonight takes the pick off and the list refills", before[0] not in after and len(after) == 20, f"{before[0]}; {len(after)} picks")
        check("react: Tonight's next pick opens in its place", open_name() == after[0], f"{open_name()}; {after[0]}")
        page.click(".done button:has-text('Undo')"); page.wait_for_timeout(800)
        check("react: undo puts it back where it was", names_now()[0] == before[0], names_now()[0])
        wanted = next(n for n in names_now() if n.startswith("Science Fiction 4"))
        row(wanted).locator("button:has-text('Want to watch')").click()
        page.wait_for_selector(".done:has-text('Added to both lists')"); page.wait_for_timeout(400)
        check("react: Want to watch leaves the list", wanted not in names_now() and len(names_now()) == 20)
        declined_us = names_now()[6]   # on Up next
        row(declined_us).locator("button:has-text('Not interested')").click()
        page.wait_for_selector(".done:has-text('for the two of you')"); page.wait_for_timeout(400)
        check("react: a reaction on Up next closes the open pick", open_name() is None
              and page.locator(f"{CARDS}[aria-expanded='true']").count() == 0, str(open_name()))
        page.screenshot(path=str(SHOTS / "p2-reacted.png"), full_page=True)

        page.click("button.mode:has-text('Sam')"); page.wait_for_timeout(600)
        def plain(count):  # the first picks that are not rewatches, which have their own reactions
            return [d["name"] for d in read_picks(page, until=(count, not_rewatch)) if not_rewatch(d)]
        declined = plain(2)[1]
        row(declined).locator("button:has-text('Not interested')").click()
        page.wait_for_selector(".done:has-text('suggested again')"); page.wait_for_timeout(400)
        seen = plain(3)[2]
        row(seen).locator("button:has-text('Seen it')").click()
        row(seen).locator("fieldset button[aria-label='9']").click()
        page.screenshot(path=str(SHOTS / "p2-seen-it.png"), full_page=True)
        row(seen).locator("button:has-text('Save')").click()
        page.wait_for_selector(".done:has-text('Saved as seen')"); page.wait_for_timeout(400)
        check("react: Not interested and Seen it leave Sam's list", declined not in names_now() and seen not in names_now() and len(names_now()) == 20)
        # From the pick page
        from_page = names_now()[0]
        row(from_page).locator("a.details").click(); page.wait_for_selector("h2#why")
        page.click(".react-panel button:has-text('Not tonight')"); page.wait_for_selector("text=Hidden for 14 days")
        page.click("text=Back to For you"); page.wait_for_selector(PICKS); page.wait_for_timeout(600)
        check("react: from the pick page too", from_page not in names_now(), from_page)
        page.screenshot(path=str(SHOTS / "p2-reactions.png"), full_page=True)

        # They stay off after reopening, and reach the library
        page.goto(URL); page.wait_for_selector(PICKS); page.click("button.mode:has-text('Sam')"); page.wait_for_timeout(600)
        check("react: still off after reopening", not {declined, seen, from_page} & set(names_now()))
        page.click("button.mode:has-text('Together')"); page.wait_for_timeout(600)
        check("react: Together's Not interested stays off Together", declined_us not in names_now() and wanted not in names_now())
        page.click("nav >> text=Library"); page.wait_for_selector(".grid li")
        page.click(f".grid li:has-text('{seen}')"); page.wait_for_selector(f"h1:has-text('{seen}')")
        ratings = page.inner_text("section:has(h2:has-text('Ratings'))")
        check("library: Seen it saved Sam's rating and a watch", "9" in ratings and page.locator("#status-A").input_value() == "watched", ratings[:120])
        page.click("nav >> text=Library"); page.click(f".grid li:has-text('{wanted}')"); page.wait_for_selector(f"h1:has-text('{wanted}')")
        check("library: Want to watch in Together put it on both lists", page.locator("#status-A").input_value() == "watchlist" and page.locator("#status-B").input_value() == "watchlist")
        # Watch that pick together and rate it 10: a watch from a pick, whose rating the check-in's satisfaction score reads.
        page.select_option("#status-A", "watched"); page.wait_for_selector("#watch-form")
        page.click("#watch-form label.chip:has-text('Both')")
        page.click("#watch-form fieldset:has-text('Your agreed rating') button[aria-label='10']")
        page.click("#watch-form button[type=submit]"); page.wait_for_selector("#watch-form", state="detached")
        check("library: a pick watched together and rated 10 is saved", page.locator("#status-A").input_value() == "watched" and page.locator("#status-B").input_value() == "watched")
        page.click("nav >> text=Library"); page.wait_for_selector(".grid li")
        check("library: titles only marked not interested stay out of view", page.locator(f".grid li:has-text('{declined}')").count() == 0)
        page.click("button:has-text('Filters')"); page.select_option("#library-filters select >> nth=1", "not_interested"); page.wait_for_timeout(300)
        page.click(f".grid li:has-text('{declined}')"); page.wait_for_selector(f"h1:has-text('{declined}')")
        check("library: Sam's Not interested saved for Sam only", page.locator("#status-A").input_value() == "not_interested" and page.locator("#status-B").input_value() == "")

        # Picks compared
        page.click("nav >> text=Settings"); page.click("text=Picks compared"); page.wait_for_selector("pre.results")
        compared = page.inner_text("pre.results")
        shown = shown_counts(compared)
        # Step 3 looked at every pick of the three lists. In each, the 16 ranked places are shared 8 and 8 by the two rankings
        # (after every pair of turns they have placed the same number), whichever goes first that day. Slates built later can only
        # add to these counts, so each ranking shows at least 8 in every mode; and All adds up the three modes.
        ranked_each = (20 - 4) // 2
        both_shown = len(shown) == 4 and all(m >= ranked_each and r >= ranked_each for part, (m, r, e) in shown.items() if part != "All")
        added_up = len(shown) == 4 and all(shown["All"][i] == sum(shown[part][i] for part in ("A", "B", "US")) for i in range(3))
        check("compare: both rankings shown and counted", both_shown and added_up,
              "recommender/reviews/exploratory: " + ", ".join(f"{part} {m}/{r}/{e}" for part, (m, r, e) in shown.items()))
        check("compare: reactions credited", re.search(r"want 1", compared) is not None and "not interested" in compared)
        check("compare: too early to judge", "verdict early" in compared and page.locator("text=/Too early: day 0 of 14/").count() == 1)
        check("compare: numbers only", "Science Fiction" not in compared and "Comedy" not in compared)
        print(compared, flush=True)
        page.screenshot(path=str(SHOTS / "p2-compare.png"), full_page=True)

        # ---- 10. The monthly check-in: the first launch of the next month looks back at this one
        reviewed = datetime.fromtimestamp(NOW_MS / 1000)
        month_name, month_key = reviewed.strftime("%B %Y"), reviewed.strftime("%Y-%m")
        def first_of_next(day):   # noon on the 1st of the month after a date
            return datetime(day.year + (day.month == 12), day.month % 12 + 1, 1, 12, 0)
        first = first_of_next(reviewed); second = first_of_next(first)
        def relaunch(at):
            """The same phone, opened for the first time on the 1st of a later month."""
            fresh = p.chromium.launch_persistent_context(profile, executable_path=CHROME, headless=True,
                                                         viewport={"width": 390, "height": 844}, device_scale_factor=2, accept_downloads=True)
            mock(fresh)
            fresh.add_init_script(SHIFT_DATE.replace("__OFFSET__", str(int(at.timestamp() * 1000) - int(time.time() * 1000))))
            tab = fresh.pages[0] if fresh.pages else fresh.new_page()
            tab.on("pageerror", lambda e: errors.append(str(e)[:300]))
            return fresh, tab
        def numbers():
            found = {}
            for item in page.locator(".numbers li").all():
                found[item.locator(".label").inner_text().strip()] = (item.locator(".value").inner_text().strip(), " ".join(item.inner_text().split()))
            return found
        def satisfaction(): return numbers().get("Satisfaction score", ("", ""))
        def changes_lines(copied):
            """The copied results' Changes made lines, which end them: triggers 1, 5, 6, 8, 9, 10 and 11, in that order."""
            return [line for line in copied.splitlines() if line.startswith("Changes made: ")]
        def by_trigger(found):
            """The Changes made lines by trigger number, or none if they are not one for each trigger in that order."""
            numbers = [int(m.group(1)) if (m := re.search(r"\(trigger (\d+)\): ", line)) else None for line in found]
            return dict(zip(numbers, found)) if numbers == [1, 5, 6, 8, 9, 10, 11] else {}
        def health_agrees(copied, refresh_offered):
            """Trigger 10's line then trigger 11's end the copied results, and the card offers Refresh now exactly when it asks for one."""
            lines = by_trigger(changes_lines(copied))
            health, sweep = lines.get(10, ""), lines.get(11, "")
            asks = re.search(r"the refresh (now|still) fetches missing and out-of-date details first", health) is not None
            return (health.startswith("Changes made: Data health (trigger 10): ") and sweep.startswith("Changes made: Titles you had seen (trigger 11): ")
                    and copied.splitlines()[-1] == sweep and refresh_offered == asks)
        def staleness():
            """The month's picks shown that nobody opened or reacted to, and the picks shown, from the review on screen."""
            got = numbers().get("Picks shown that nobody opened or reacted to", ("", ""))
            counts = re.search(r"Based on ([\d,]+) of ([\d,]+) picks? shown", got[1])
            return (int(counts.group(1).replace(",", "")), int(counts.group(2).replace(",", ""))) if counts else None
        def stale(counts): return counts is not None and counts[1] > 0 and counts[0] / counts[1] > 0.7
        ctx.close(); ctx, page = relaunch(first)

        # The card on For you appears once the background job has reviewed the month
        page.goto(URL); page.wait_for_selector("#checkin-card", timeout=300000)
        page.wait_for_selector(PICKS); page.wait_for_timeout(1500)   # the picks on screen are logged as shown in the new month
        refresh_offered = page.locator("#checkin-card-refresh").count() == 1
        card = " ".join(page.inner_text("#checkin-card").split())
        check("card: For you asks about the month just reviewed, with where its numbers stand",
              f"{month_name} check-in".lower() in card.lower() and re.search(r"\d+ on target · \d+ short of target · \d+ not enough to say\.", card) is not None, card)
        check("card: neither of you has answered the pulse yet", "Neither of you has answered the pulse yet." in card, card)
        page.screenshot(path=str(SHOTS / "p3-check-in-card.png"), full_page=True)
        page.click("#checkin-card >> text=Open the check-in"); page.wait_for_selector("h1:has-text('Monthly check-in')"); page.wait_for_selector("h2#numbers")
        check("check-in: the first launch of the month reviews the month before", page.text_content("h2#numbers").strip() == month_name, page.text_content("h2#numbers"))
        got = numbers()
        tests = [got.get(f"Picks against review scores alone, {who}") for who in ("Sam", "Alex", "Together")]
        check("check-in: each mode is tested against review scores alone, with its sample",
              all(t is not None and (re.fullmatch(r"[+−]\d\.\d\d \(\d\.\d\d against \d\.\d\d\)", t[0]) and re.search(r"Based on \d+ rated titles, \d+ hidden in each of 10 draws", t[1])) for t in tests), str(tests))
        shown_line, genre_line, seen_line = got.get("Different titles shown"), got.get("Most-shown genre"), got.get("Picks you had already seen")
        check("check-in: how many different titles were shown, and the most-shown genre",
              shown_line is not None and re.fullmatch(r"\d+% \(\d+ of [\d,]+\)", shown_line[0]) is not None
              and genre_line is not None and re.fullmatch(r"\d+% (Science Fiction|Comedy|Drama)", genre_line[0]) is not None, f"{shown_line} {genre_line}")
        check("check-in: the Seen it reaction is counted against the picks shown", seen_line is not None and re.search(r"Based on 1 marked Seen it of \d+ picks shown", seen_line[1]) is not None, str(seen_line))
        liked = got.get("Picks watched that you liked", ("", ""))
        check("check-in: the pick that was watched and rated is counted, with its sample",
              re.match(r"100% against \d+% of all ratings", liked[0]) is not None and "1 liked of 1 rated pick" in liked[1], str(liked))
        check("check-in: data health", re.fullmatch(r"\d+%", got.get("Library titles with their details", ("", ""))[0]) is not None)
        changes = " ".join(page.inner_text("#changes-made").split())
        check("check-in: the first review is a baseline month, and nothing is changed",
              page.locator("text=/Baseline month 1 of 3:/").count() == 1 and "Variety of the picks (trigger 5): no change" in changes
              and ("since this is baseline month 1 of 3." in changes and "From the fourth check-in on, two months in a row like this take the relevance weight from 0.70 to" in changes
                   or "The relevance weight stays at 0.70." in changes)
              and "and is 0.70 on this phone now." in changes and page.locator("#checkin-card-change").count() == 0, changes)
        copied = page.inner_text("pre.results")
        found = changes_lines(copied)
        lines = by_trigger(found)
        check("check-in: the copied results end with the changes made: the balance, variety, exploration, staleness, data health, then the sweep",
              lines.get(1, "").startswith("Changes made: Balance of the parts (trigger 1): no change")
              and lines.get(5, "").startswith("Changes made: Variety of the picks (trigger 5): no change")
              and lines.get(6, "").startswith("Changes made: Exploratory picks (trigger 6): no change")
              and lines.get(8, "").startswith("Changes made: Picks going stale (trigger 8): no change") and health_agrees(copied, refresh_offered), "\n".join(found))
        fitted = lines.get(9, "")
        check("check-in: the first review fits the score calibration on the picks tests, and the check-in shows what it means",
              re.match(r"Changes made: Score calibration \(trigger 9\): fitted for (Sam|Alex|Together)(, (Sam|Alex|Together))*( and (Sam|Alex|Together))?, a first fit", fitted) is not None
              and re.search(r"a pick scoring 0\.80 has, on this phone's fit, a \d+% chance", page.inner_text("#changes-made")) is not None, fitted)
        check("check-in: the balance of the parts in force is the starting one",
              "On this phone: content 0.47, collaborative 0.32, quality 0.21." in page.inner_text("#weights"), page.inner_text("#weights"))
        check("check-in: 4 of the 20 picks are exploratory on this phone, as a slate starts",
              "On this phone it is 4 now." in page.inner_text("#exploratory-slots"), page.inner_text("#exploratory-slots"))
        counts = staleness()
        check("check-in: the picks shown that nobody opened or reacted to are counted, out of the picks shown",
              counts is not None and counts[1] > 0 and counts[0] < counts[1] and re.search(rf"Based on 1 marked Seen it of {counts[1]} picks shown", seen_line[1] if seen_line else "") is not None,
              str(counts))
        check("check-in: the copied results are summaries, with no titles", copied.startswith(f"Monthly check-in, {month_name}") and re.search(r"(Science Fiction|Comedy|Drama) \d", copied) is None)
        picks_tests = {label: text for label, (_, text) in got.items() if label.startswith(("Picks against review scores alone", "Liked titles found in the top 10"))}
        check("check-in: each picks test says what a random order of the same list would score",
              len(picks_tests) == 6 and all(re.search(r"Chance level: 0\.\d\d, what a random order of the same list would score\.", text) for text in picks_tests.values()), str(list(picks_tests.values())[:1]))
        check("check-in: no other number claims a chance level, and the copied text gives it for those six",
              not any("Chance level" in text for label, (_, text) in got.items() if label not in picks_tests) and len(re.findall(r"chance level 0\.\d\d;", copied)) == 6, copied[:600])

        # The pulse: one tap each, and the satisfaction score it feeds (60 for a mean rating of 10, then 40 x the mean pulse / 5)
        check("pulse: the question, and a row of five taps for each of you",
              "how well did this month's picks fit you" in page.inner_text("section:has(h2#pulse)")
              and page.locator("section:has(h2#pulse) button.tap").count() == 10 and page.locator("[role=group][aria-label=\"Sam's pulse\"] button").count() == 5
              and page.locator("[role=group][aria-label=\"Alex's pulse\"] button").count() == 5 and page.locator("section:has(h2#pulse) button[aria-pressed=true]").count() == 0)
        check("satisfaction: no score before an answer, and the line says what is missing",
              satisfaction()[0] == "–" and "a mean rating of 10.0 over 1 rated pick and no pulse answered yet" in satisfaction()[1], str(satisfaction()))
        page.click("#pulse-A-4"); page.wait_for_selector("#pulse-note")
        check("pulse: one tap saves one answer, and the score uses it as it stands",
              page.get_attribute("#pulse-A-4", "aria-pressed") == "true" and satisfaction()[0] == "92 out of 100" and "a mean pulse of 4.0 (Sam 4)" in satisfaction()[1]
              and "Saved Sam's answer." in page.inner_text("#pulse-note"), str(satisfaction()))
        page.click("#pulse-B-2"); page.wait_for_selector("#pulse-note")
        check("pulse: both answers give their mean", satisfaction()[0] == "84 out of 100" and "a mean pulse of 3.0 (Sam 4, Alex 2)" in satisfaction()[1] and "On target" in satisfaction()[1], str(satisfaction()))
        page.click("#pulse-A-1"); page.wait_for_selector("#pulse-note")
        check("pulse: a second tap changes the answer instead of adding one",
              page.locator("section:has(h2#pulse) button[aria-pressed=true]").count() == 2 and page.get_attribute("#pulse-A-4", "aria-pressed") == "false"
              and satisfaction()[0] == "72 out of 100" and "Short of target" in satisfaction()[1] and "(Sam 1, Alex 2)" in satisfaction()[1], str(satisfaction()))
        page.screenshot(path=str(SHOTS / "p3-check-in.png"), full_page=True)
        page.reload(); page.wait_for_selector("h2#pulse"); page.wait_for_timeout(1000)
        check("pulse: the answers are still there after reopening",
              page.get_attribute("#pulse-A-1", "aria-pressed") == "true" and page.get_attribute("#pulse-B-2", "aria-pressed") == "true" and satisfaction()[0] == "72 out of 100", str(satisfaction()))
        copied = page.inner_text("pre.results")
        check("check-in: the copied results carry the satisfaction score and its answers, and still no titles",
              "Satisfaction score: 72 out of 100 (target 80 or higher; short of target;" in copied and "a mean pulse of 1.5 (Sam 1, Alex 2)" in copied
              and re.search(r"(Science Fiction|Comedy|Drama) \d", copied) is None, copied[-260:])
        reminder = page.inner_text("#backup-status").strip()
        check("backup: the reminder says when the last backup was made", re.fullmatch(r"Last backup: (today|yesterday|\d+ days ago)\.", reminder) is not None, reminder)

        # Done: the card on For you notices the answers, and goes when the check-in is marked done on this phone
        page.click("nav >> text=For you"); page.wait_for_selector("#checkin-card")
        check("card: both answers are noticed", "Both of you have answered the pulse." in page.inner_text("#checkin-card"), page.inner_text("#checkin-card"))
        page.click("#checkin-card >> text=Open the check-in"); page.wait_for_selector("#checkin-done-button")
        page.click("#checkin-done-button"); page.wait_for_selector("h1:has-text('For you')"); page.wait_for_timeout(1000)
        check("done: Done goes back to For you and takes the card off", page.locator("#checkin-card").count() == 0)
        page.reload(); page.wait_for_selector(PICKS); page.wait_for_timeout(1500)
        check("done: the card stays off after reopening", page.locator("#checkin-card").count() == 0)
        page.goto(URL + "#/settings/check-in"); page.wait_for_selector("h2#numbers")
        check("done: the check-in says it is marked done, and has no Done button", page.locator("#checkin-done").count() == 1 and page.locator("#checkin-done-button").count() == 0)
        page.reload(); page.wait_for_selector("h2#numbers"); page.wait_for_timeout(1500)
        check("check-in: a month is reviewed once", page.locator("label.month").count() == 0 and page.locator("h2#numbers").count() == 1)

        # The 1st of the month after: the next month's review brings the card back, and Hide takes it off
        ctx.close(); ctx, page = relaunch(second)
        next_name, next_key = first.strftime("%B %Y"), first.strftime("%Y-%m")
        page.goto(URL); page.wait_for_selector("#checkin-card", timeout=300000)
        check("later month: the next review brings the card back", f"{next_name} check-in".lower() in page.inner_text("#checkin-card").lower(), page.inner_text("#checkin-card"))
        page.click("#checkin-card >> text=Open the check-in"); page.wait_for_selector("h2#numbers")
        check("later month: two reviews, the newest first, and the second baseline month",
              page.locator("label.month option").count() == 2 and page.text_content("h2#numbers").strip() == next_name and page.locator("text=/Baseline month 2 of 3:/").count() == 1,
              f"{page.locator('label.month option').count()} months, {page.text_content('h2#numbers')}")
        got = numbers()
        check("later month: no pick was watched that month, and it says so instead of guessing",
              got.get("Picks watched that you liked", ("", ""))[0] == "–" and "0 liked of 0 rated picks" in got.get("Picks watched that you liked", ("", ""))[1]
              and satisfaction()[0] == "–" and "no rated pick watched yet and no pulse answered yet" in satisfaction()[1], str(satisfaction()))
        check("later month: the new month has no answers yet", page.locator("section:has(h2#pulse) button[aria-pressed=true]").count() == 0)
        page.select_option("label.month select", month_key); page.wait_for_selector(f"h2#numbers:has-text('{month_name}')")
        page.wait_for_timeout(500)
        check("later month: each month keeps its own answers",
              page.get_attribute("#pulse-A-1", "aria-pressed") == "true" and page.get_attribute("#pulse-B-2", "aria-pressed") == "true" and satisfaction()[0] == "72 out of 100", str(satisfaction()))
        page.click("nav >> text=For you"); page.wait_for_selector("#checkin-card")
        page.click("#checkin-card button:has-text('Hide')"); page.wait_for_timeout(1000)
        check("hide: Hide takes the card off For you", page.locator("#checkin-card").count() == 0)
        page.reload(); page.wait_for_selector(PICKS); page.wait_for_timeout(1500)
        check("hide: the card stays off after reopening", page.locator("#checkin-card").count() == 0)
        wait_idle(page)

        # The third review is the last baseline month. From the fourth, trigger 5 moves the relevance weight a step when two
        # months in a row call for it (spec, section 4, Improvement triggers; the owner's decision of 21 December 2026), and a
        # baseline month can be the first of the two. The picks reviewed are the ones on screen at each launch, so whether a
        # month calls for a change depends on the day: each review is checked against the numbers it shows.
        def variety():
            """Which ways the review on screen pushes the weight (-1 for more variety, 1 for less, 0 neither), and its numbers."""
            got = numbers()
            shown_line, genre_line = got.get("Different titles shown", ("", ""))[0], got.get("Most-shown genre", ("", ""))[0]
            return variety_ways(shown_line, genre_line), f"{shown_line}; {genre_line}"
        def weight_now(text):
            found = re.search(r"and is (\d\.\d\d) on this phone now\.", text)
            return float(found.group(1)) if found else None
        def run_again():
            page.click("button:has-text('Run this check-in again')")
            try: page.wait_for_selector("button:has-text('Working')", timeout=5000)
            except Exception: pass   # a quick run may be over before it is seen
            page.wait_for_selector("button:has-text('Run this check-in again'):not([disabled])", timeout=300000); page.wait_for_timeout(500)
            return " ".join(page.inner_text("#changes-made").split())

        third = first_of_next(second); fourth = first_of_next(third); fifth = first_of_next(fourth)
        ctx.close(); ctx, page = relaunch(third)
        page.goto(URL); page.wait_for_selector(f"#checkin-card:has-text('{second.strftime('%B %Y')} check-in')", timeout=300000)
        page.wait_for_selector(PICKS); page.wait_for_timeout(1500)
        page.click("#checkin-card >> text=Open the check-in"); page.wait_for_selector("h2#numbers")
        changes = " ".join(page.inner_text("#changes-made").split())
        check("third month: the last baseline month changes nothing",
              page.locator("text=/Baseline month 3 of 3:/").count() == 1 and "Variety of the picks (trigger 5): no change" in changes and "and is 0.70 on this phone now." in changes, changes)
        earlier_ways, _ = variety()
        earlier_stale = stale(staleness())
        wait_idle(page)

        made = []   # (month reviewed, weight after, weight before) for each change, as model_state should hold them
        rested = []   # the same for trigger 8's days shown without a reaction before a title rests
        fatigue = {"days": 5, "moved": False, "stale": earlier_stale}
        explored, slots = [], {"n": 4}   # trigger 6's changes, and the exploratory places in force
        reweighed, balance = [], {"now": "content 0.47, collaborative 0.32, quality 0.21"}   # the months trigger 1 changed the balance, and the balance in force
        def weights_agrees(number, reviewed, line):
            """Trigger 1's line, and the balance the check-in shows in force: the one the line moved it to, if it moved."""
            parts = r"(content \d\.\d\d, collaborative \d\.\d\d, quality \d\.\d\d)"
            went = re.search(rf"the balance went from {parts} to {parts}, because", line)
            back = re.search(rf"back to {parts}, because", line)
            now = went.group(2) if went else back.group(1) if back else balance["now"]
            shown = page.inner_text("#weights")
            check(f"check-in {number}: the balance of the parts follows the weight update, and the check-in shows the balance in force",
                  line.startswith("Changes made: Balance of the parts (trigger 1): ") and (went is None or went.group(1) == balance["now"])
                  and f"On this phone: {now}." in shown, f"{line} | {shown}")
            if went or back: reweighed.append(reviewed.strftime("%Y-%m"))
            balance["now"] = now
        def exploration_agrees(number, reviewed, line):
            """Trigger 6's line, and the count in force that the check-in shows and For you's picks are built with."""
            moved = re.search(r"(\d) of the 20 picks are exploratory now, instead of (\d),", line)
            now = int(moved.group(1)) if moved else slots["n"]
            check(f"check-in {number}: the exploratory places follow the hit rates, and the check-in shows how many are in force",
                  line.startswith("Changes made: Exploratory picks (trigger 6): ") and (moved is None or int(moved.group(2)) == slots["n"])
                  and f"On this phone it is {now} now." in page.inner_text("#exploratory-slots"), line)
            if moved: explored.append((reviewed.strftime("%Y-%m"), now, slots["n"]))
            slots["n"] = now
        def staleness_agrees(number, reviewed, card, copied_line):
            """Trigger 8 against this month's numbers and the month before's: 3 days after two stale months in a row, 5 once not stale."""
            counts, before = staleness(), fatigue["days"]
            now_stale = stale(counts)
            after = (3 if fatigue["stale"] and not fatigue["moved"] else 5) if now_stale and before == 5 else (3 if now_stale else 5)
            prefix = "Changes made: Picks going stale (trigger 8): "
            pct = f"{int(100 * counts[0] / counts[1] + 0.5)}% of the picks shown were not opened or reacted to ({counts[0]:,} of {counts[1]:,}; target 70% or lower)" if counts else ""   # rounded as Math.round does
            said = (f"a title rests after 3 days shown without a reaction instead of 5, and the candidates are gathered again, because {pct}, and the month before too." if after < before
                    else f"a title rests after 5 days shown without a reaction again, because {pct}." if after > before
                    else f"a title still rests after 3 days shown without a reaction, because {pct}." if before == 3
                    else "no change yet." if now_stale else f"no change, because {pct}.")
            told = ("The picks were going stale" in card) == (after < before) and ("The picks are being reacted to again" in card) == (after > before)
            check(f"check-in {number}: titles rest sooner after two stale months in a row, and as before once the picks are reacted to",
                  counts is not None and copied_line.startswith(prefix + said) and told
                  and f"On this phone it is {after} days now." in page.inner_text("#fatigue-days"), f"{counts} {before} → {copied_line}")
            if after != before: rested.append((reviewed.strftime("%Y-%m"), after, before))
            fatigue.update(days=after, moved=after != before, stale=now_stale)
        def review_after_baseline(at, reviewed, number, earlier_ways, earlier_moved, before):
            """Relaunches on the 1st of a month and checks trigger 5's decision on the month before against two months' numbers."""
            global ctx, page
            ctx.close(); ctx, page = relaunch(at)   # the last month's card is still up until this review replaces it
            page.goto(URL); page.wait_for_selector(f"#checkin-card:has-text('{reviewed.strftime('%B %Y')} check-in')", timeout=300000)
            page.wait_for_selector(PICKS); wait_idle(page)
            card = " ".join(page.inner_text("#checkin-card").split())
            refresh_offered = page.locator("#checkin-card-refresh").count() == 1
            page.click("#checkin-card >> text=Open the check-in"); page.wait_for_selector("h2#numbers")
            ways, said = variety()
            changes = " ".join(page.inner_text("#changes-made").split())
            after = weight_now(changes)
            possible = weights_after(ways, earlier_ways, earlier_moved, before)
            moved = after is not None and after != before
            waiting = 0 not in ways and not moved
            check(f"check-in {number}: the weight follows two months in a row of variety numbers",
                  page.locator(f"text=/Check-in {number}: past the baseline months/").count() == 1 and after in possible
                  and (f"the relevance weight went from {before:.2f} to {after:.2f}, because" in changes and "the month before called for" in changes if moved
                       else "Variety of the picks (trigger 5): no change" in changes)
                  and (not waiting or ("no change yet" in changes and "a change needs two months in a row" in changes)),
                  f"{said} → {changes}")
            print(changes, flush=True)
            check(f"check-in {number}: the card on For you says what changed, and only when something did",
                  (f"the relevance weight went from {before:.2f} to {after:.2f}." in card) == moved if after else False, card)
            copied = page.inner_text("pre.results")
            found = changes_lines(copied)
            lines = by_trigger(found)
            check(f"check-in {number}: the copied results end with the decisions: the balance, variety, exploration, staleness, data health, then the sweep",
                  lines.get(5, "").startswith("Changes made: Variety of the picks (trigger 5): " + (f"the relevance weight went from {before:.2f}" if moved else "no change"))
                  and health_agrees(copied, refresh_offered), "\n".join(found))
            weights_agrees(number, reviewed, lines.get(1, ""))
            exploration_agrees(number, reviewed, lines.get(6, ""))
            staleness_agrees(number, reviewed, card, lines.get(8, ""))
            page.screenshot(path=str(SHOTS / f"p3-check-in-{number}.png"), full_page=True)
            again = run_again()
            check(f"check-in {number}: running it again decides the same and moves the weight no further",
                  f"and is {after:.2f} on this phone now." in again and (f"went from {before:.2f} to {after:.2f}" in again) == moved if after else False, again)
            if moved: made.append((reviewed.strftime("%Y-%m"), after, before))
            wait_idle(page)
            return ways, moved, after if after is not None else before

        ways, moved, relevance = review_after_baseline(fourth, third, 4, earlier_ways, False, 0.7)
        ways, moved, relevance = review_after_baseline(fifth, fourth, 5, ways, moved, relevance)
        print(f"trigger 1 changes made: {reweighed or 'none'}; trigger 5: {made or 'none'}; trigger 6: {explored or 'none'}; trigger 8: {rested or 'none'}", flush=True)

        # Backups keep the signals (household data) and still leave slates out
        page.click("nav >> text=Settings"); page.click("text=Make a backup")
        with page.expect_download() as info: page.click("button:has-text('Save the file')")
        saved = Path(tempfile.mkdtemp()) / "c.sqlite"; info.value.save_as(saved)
        db = sqlite3.connect(saved)
        kinds = dict(db.execute("SELECT type, COUNT(*) FROM signal GROUP BY type").fetchall())
        arms = {row[0] for row in db.execute("SELECT DISTINCT arm FROM signal")}
        check("backup: signals kept with their arm", kinds.get("impression", 0) >= 20 and kinds.get("not_interested") == 2 and kinds.get("seen") == 1
              and kinds.get("watchlist") == 1 and kinds.get("not_tonight") == 1 and {"model", "reviews"} <= arms, str(kinds))
        check("backup: still no slates", db.execute("SELECT COUNT(*) FROM slate").fetchone()[0] == 0)
        pulses = db.execute("SELECT month, profile_id, score FROM pulse ORDER BY month, profile_id").fetchall()
        check("backup: the pulse answers kept, and the phone's own done marker left out",
              pulses == [(month_key, "A", 1), (month_key, "B", 2)] and db.execute("SELECT COUNT(*) FROM settings WHERE key = 'checkin_done_month'").fetchone()[0] == 0, str(pulses))
        states = db.execute("SELECT month, setting, value, previous, trigger FROM model_state ORDER BY month").fetchall()
        health_rows = [row for row in states if row[1] == "refresh_first"]
        check("backup: the changes the check-ins made are kept, with the value before each, and only those",
              [row for row in states if row[1] == "relevance"] == [(month, "relevance", value, previous, 5) for month, value, previous in made]
              and [row for row in states if row[1] == "exploratory_slots"] == [(month, "exploratory_slots", value, previous, 6) for month, value, previous in explored]
              and [row for row in states if row[1] == "fatigue_days"] == [(month, "fatigue_days", value, previous, 8) for month, value, previous in rested]
              and sorted(row[0] for row in states if row[1].startswith("weight_")) == sorted(month for month in reweighed for _ in range(3))
              and all(row[4] == 1 for row in states if row[1].startswith("weight_"))
              and {row[1] for row in states if not row[1].startswith("calibration_")} <= {"relevance", "exploratory_slots", "fatigue_days", "refresh_first", "weight_content", "weight_collaborative", "weight_quality"}
              and (calibration := [row for row in states if row[1].startswith("calibration_")]) != [] and len(calibration) % 5 == 0 and all(row[4] == 9 for row in calibration)
              and all(row[4] == 10 and row[2] in (0, 1) and row[3] == 1 - row[2] for row in health_rows), str(states))
        counted = {(row[0], row[1]): row[2] for row in states if row[1].endswith("_ratings")}
        fitted_months = sorted({month for month, _ in counted})
        check("backup: each person's calibration counts the ratings their profile uses, those rated together included",
              fitted_months != [] and all(counted.get((month, "calibration_US_ratings"), 0) > 0
                                          and all(counted.get((month, f"calibration_{p}_ratings"), 0) >= counted[(month, "calibration_US_ratings")] for p in ("A", "B"))
                                          for month in fitted_months if (month, "calibration_US_ratings") in counted), str(counted))
        db.close()
        page.click("nav >> text=Settings"); page.click("a:has-text('Monthly check-in')"); page.wait_for_selector("#backup-status")
        check("backup: right after a backup the reminder says today", page.inner_text("#backup-status").strip() == "Last backup: today.", page.inner_text("#backup-status"))
        page.click("nav >> text=Settings")

        page.click("text=Clear cached data"); page.click("text=Tap again to clear"); page.wait_for_selector("text=Cached data cleared")
        page.click("nav >> text=For you"); page.wait_for_timeout(1500)
        check("clear: slates gone with the cache", page.locator(PICKS).count() == 0 or page.locator("text=Picked from").count() == 0)

        # ---- 11. Data health (trigger 10): the cache cleared, and the next month's first launch without a network, so the
        # library's titles have no details when the month is reviewed. The check-in asks for a refresh, and Refresh now on
        # the card fetches them once the network is back.
        sixth = first_of_next(fifth)
        ctx.close(); ctx, page = relaunch(sixth)
        ctx.set_offline(True)
        page.goto(URL); page.wait_for_selector(f"#checkin-card:has-text('{fifth.strftime('%B %Y')} check-in')", timeout=300000)
        card = " ".join(page.inner_text("#checkin-card").split())
        button = page.locator("#checkin-card-refresh")
        check("data health: the card says details are missing, and offers Refresh now once there is a network",
              "Some titles' details are missing or out of date, so the refresh fetches them first." in card
              and button.count() == 1 and button.is_disabled() and button.inner_text().strip() == "Needs a network", card)
        page.click("#checkin-card >> text=Open the check-in"); page.wait_for_selector("h2#numbers")
        titles = re.search(r"(\d+) of (\d+) titles?", numbers().get("Library titles with their details", ("", ""))[1])
        changes = " ".join(page.inner_text("#changes-made").split())
        check("data health: the check-in says the refresh fetches them first, and why",
              titles is not None and titles.group(1) == "0"
              and re.search(rf"Data health \(trigger 10\): the refresh (now|still) fetches missing and out-of-date details first, because 100% of the library's titles have no details \({titles.group(2)} of {titles.group(2)};", changes) is not None,
              changes)
        page.click("nav >> text=Settings"); page.wait_for_selector("#refresh-first")
        check("data health: Settings says so beside Refresh now", "fetches those first" in page.inner_text("#refresh-first"))
        before_details = calls["details"]
        ctx.set_offline(False); page.evaluate("dispatchEvent(new Event('online'))")
        page.click("nav >> text=For you"); page.wait_for_selector("#checkin-card-refresh:not([disabled])", timeout=20000)
        page.click("#checkin-card-refresh"); page.wait_for_selector("#checkin-card-refreshed", timeout=120000)
        refreshed = page.inner_text("#checkin-card-refreshed")
        check("data health: Refresh now fetches every library title's details", titles is not None
              and refreshed.strip() == f"Refreshed: {titles.group(2)} titles' details updated." and calls["details"] - before_details >= int(titles.group(2)),
              f"{refreshed} ({calls['details'] - before_details} detail calls)")
        page.screenshot(path=str(SHOTS / "p3-data-health.png"), full_page=True)

        # ---- 12. The sweep (trigger 11): many picks marked Seen it in a month, so the next month's check-in offers a list of
        # well-known titles from the household's top genres to mark as seen and rate, once.
        wait_idle(page); page.reload(); page.wait_for_selector(PICKS, timeout=300000)
        page.click("button.mode:has-text('Together')"); page.wait_for_timeout(600); see_every_pick(page)
        marked = []
        for _ in range(10):
            name = plain(1)[0]
            row(name).locator("button:has-text('Seen it')").click()
            row(name).locator("button:has-text('Save without a rating')").click()
            page.wait_for_selector(".done:has-text('Saved as seen')"); page.wait_for_timeout(400)
            marked.append(name)
        see_every_pick(page); wait_idle(page)
        seventh = first_of_next(sixth)
        ctx.close(); ctx, page = relaunch(seventh)
        page.goto(URL); page.wait_for_selector(f"#checkin-card:has-text('{sixth.strftime('%B %Y')} check-in')", timeout=300000)
        page.wait_for_selector(PICKS); wait_idle(page)
        card = " ".join(page.inner_text("#checkin-card").split())
        offered = page.locator("#checkin-card-sweep").count() == 1
        page.click("#checkin-card >> text=Open the check-in"); page.wait_for_selector("h2#numbers")
        seen_numbers = re.search(r"Based on (\d+) marked Seen it of (\d+) picks? shown", numbers().get("Picks you had already seen", ("", ""))[1])
        changes = " ".join(page.inner_text("#changes-made").split())
        over = seen_numbers is not None and int(seen_numbers.group(1)) / int(seen_numbers.group(2)) > 0.2
        check("sweep: over 20% of the picks shown were marked Seen it, so the check-in offers a sweep, and says why",
              over and offered and "Many picks were titles you had already seen" in card
              and re.search(rf"Titles you had seen \(trigger 11\): a sweep is offered, because \d+% of the picks shown were ones you had already seen \({seen_numbers.group(1)} of {seen_numbers.group(2)}\), over 20%\.", changes) is not None,
              f"{seen_numbers.group(0) if seen_numbers else 'no numbers'}; {changes[-400:]}")
        page.click("nav >> text=For you"); page.click("#checkin-card-sweep"); page.wait_for_selector("h1:has-text('Titles you may have seen')")
        page.wait_for_selector("ul.sweep li .name")
        listed = page.locator("ul.sweep li .name").all_inner_texts()
        check("sweep: it lists up to 20 well-known titles, none of them already in the library",
              0 < len(listed) <= 20 and not any(name.split(" (")[0] in marked for name in listed), str(listed[:5]))
        first_item, second_item = page.locator("ul.sweep li").nth(0), page.locator("ul.sweep li").nth(1)
        first_name = first_item.locator(".name").inner_text().split(" (")[0]
        page.check(".who label:has-text('Sam') input")
        first_item.locator("button:has-text('Seen it')").click()
        first_item.locator("fieldset button[aria-label='8']").click(); first_item.locator("button:text-is('Save')").click()
        page.wait_for_selector("ul.sweep li .done >> nth=0")
        page.check(".who label:has-text('Both of us') input")
        second_item.locator("button:has-text('Seen it')").click(); second_item.locator("button:has-text('Save without a rating')").click()
        page.wait_for_selector("ul.sweep li .done >> nth=1")
        saved = page.locator("ul.sweep li .done").all_inner_texts()
        check("sweep: a title marked seen says by whom, and with what rating", saved == ["Seen by Sam, rated 8.", "Seen by both of you."], str(saved))
        page.screenshot(path=str(SHOTS / "p3-sweep.png"), full_page=True)
        page.click("#sweep-done"); page.wait_for_selector("h1:has-text('For you')"); page.wait_for_selector("#checkin-card"); page.wait_for_timeout(800)
        check("sweep: Done takes the offer off the card, and it stays off", page.locator("#checkin-card-sweep").count() == 0)
        page.reload(); page.wait_for_selector("#checkin-card"); page.wait_for_timeout(1500)
        check("sweep: still off after reopening", page.locator("#checkin-card-sweep").count() == 0)
        page.click("nav >> text=Settings"); page.click("text=Make a backup")
        with page.expect_download() as info: page.click("button:has-text('Save the file')")
        saved_file = Path(tempfile.mkdtemp()) / "d.sqlite"; info.value.save_as(saved_file)
        db = sqlite3.connect(saved_file)
        swept = db.execute("SELECT t.name, r.rater, r.score FROM title t LEFT JOIN rating r ON r.title_id = t.id AND r.source = 'sweep' WHERE t.source = 'sweep' ORDER BY r.rater IS NULL").fetchall()
        check("sweep: the titles marked are in the library, with Sam's rating, and the phone's done marker stays out of a backup",
              len(swept) == 2 and swept[0] == (first_name, "A", 8.0) and swept[1][1] is None
              and db.execute("SELECT COUNT(*) FROM watch_event WHERE source = 'sweep'").fetchone()[0] == 2
              and db.execute("SELECT COUNT(*) FROM settings WHERE key = 'sweep_done_month'").fetchone()[0] == 0, f"{swept}; marked {first_name}")
        db.close()

        # ---- 13. To rate: the picks marked Seen it without a rating wait on a shelf of their own until someone rates them,
        # and rating one there leaves today's picks as they are
        page.click("nav >> text=For you"); page.wait_for_selector(PICKS)
        page.click("button.mode:has-text('Together')"); page.wait_for_timeout(800)
        def to_rate():
            labels = page.locator(".shelf-rate .spine").evaluate_all("spines => spines.map((spine) => spine.getAttribute('aria-label'))")
            return [re.sub(r"( \(\d{4}\))?, not rated yet$", "", label) for label in labels]
        waiting = to_rate()
        check("to rate: the picks marked Seen it together without a rating wait on Together's To rate shelf, the latest first",
              waiting[:len(marked)] == list(reversed(marked)) and len(waiting) <= 12, f"{waiting}; marked {marked}")
        check("to rate: a title the sweep marked seen without a rating is not asked about", swept[1][0] not in waiting, swept[1][0])
        page.locator("section.shelf-rate").screenshot(path=str(SHOTS / "p3-to-rate.png"))
        page.emulate_media(color_scheme="dark"); page.wait_for_timeout(300)
        page.screenshot(path=str(SHOTS / "p3-for-you-dark.png"), full_page=True)
        page.emulate_media(color_scheme="light"); page.wait_for_timeout(300)
        picks_before = pick_names(page)
        latest = waiting[0]
        page.click(f".shelf-rate .spine[aria-label^={json.dumps(latest + ' (')}]"); page.wait_for_selector("#open-rate")
        check("to rate: tapping a spine opens its rating under the shelf, and closes the open pick",
              page.inner_text("#open-rate h3") == latest and page.locator("#open-pick").count() == 0
              and page.locator("#open-rate legend").inner_text().startswith("Your agreed rating"), page.inner_text("#open-rate h3"))
        check("to rate: Save waits for a rating", page.locator("#open-rate button:text-is('Save')").is_disabled())
        page.click("#open-rate fieldset button[aria-label='7']")
        page.screenshot(path=str(SHOTS / "p3-to-rate-open.png"), full_page=True)
        page.click("#open-rate button:text-is('Save')"); page.wait_for_selector(".done:has-text('Rating saved')"); page.wait_for_timeout(600)
        check("to rate: a rating takes the title off the shelf and closes it", latest not in to_rate() and len(to_rate()) == len(waiting) - 1
              and page.locator("#open-rate").count() == 0, str(to_rate()[:3]))
        check("to rate: today's picks stay as they were", pick_names(page) == picks_before)
        page.click(".done button:has-text('Undo')"); page.wait_for_timeout(800)
        check("to rate: undo puts it back on the shelf", to_rate() == waiting, str(to_rate()[:3]))
        page.click(f".shelf-rate .spine[aria-label^={json.dumps(latest + ' (')}]"); page.wait_for_selector("#open-rate")
        page.click(f"{CARDS} >> nth=0"); page.wait_for_selector("#open-pick")
        check("to rate: opening a pick closes the rating", page.locator("#open-rate").count() == 0)
        page.click(f".shelf-rate .spine[aria-label^={json.dumps(latest + ' (')}]"); page.wait_for_selector("#open-rate")
        page.click("#open-rate button:has-text('Not now')"); page.wait_for_timeout(300)
        check("to rate: Not now closes it and leaves it on the shelf", page.locator("#open-rate").count() == 0 and to_rate() == waiting)
        page.click(f".shelf-rate .spine[aria-label^={json.dumps(latest + ' (')}]"); page.wait_for_selector("#open-rate")
        page.click("#open-rate fieldset button[aria-label='7']"); page.click("#open-rate button:text-is('Save')")
        page.wait_for_selector(".done:has-text('Rating saved')"); page.wait_for_timeout(600)
        page.click("button.mode:has-text('Sam')"); page.wait_for_timeout(800)
        sam_waiting = to_rate()
        check("to rate: Sam is asked about the rest watched together, and not the one the two agreed a rating for",
              latest not in sam_waiting and set(waiting[1:len(marked)]) <= set(sam_waiting), f"{sam_waiting}")
        page.click("nav >> text=Library"); page.click(f".grid li:has-text('{latest}')"); page.wait_for_selector(f"h1:has-text('{latest}')")
        ratings = " ".join(page.inner_text("section:has(h2:has-text('Ratings'))").split())
        check("to rate: the agreed rating is in the library", "7" in ratings, ratings[:120])

        check("no page errors", not errors, "; ".join(errors[:3]))
        ctx.close()
finally:
    os.killpg(server.pid, signal.SIGTERM)

passed = sum(ok for _, ok in results)
print(f"\n{passed} of {len(results)} checks passed")
sys.exit(0 if passed == len(results) else 1)
