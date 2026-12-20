"""Browser test of updating a phone from the build that imported the vault's notes.

The build before the clean-up imports the made-up vault, notes and all, and the
household finishes the import (Finish import deletes the staged rows, as it did
on the real phones). The first clean-up, which recognised the notes only by
those staged rows, then opens the same browser profile and finds nothing to
remove. The build under test opens it next, as an installed app does after an
update. It must remove the notes the import made, keep every other note, and
leave none of the removed text in the stored files. Backups made before the
update, with and without the staged rows, are cleaned as they come in, by
Combine and by Restore, so they cannot bring the notes back.
"""
import os, re, signal, subprocess, sys, tempfile, time
from pathlib import Path
from playwright.sync_api import sync_playwright
from harness import CHROME, ROOT, build, dist
from vault_sample import BUNDLE, mock

SHOTS = Path(sys.argv[1]); SHOTS.mkdir(exist_ok=True)
PORT = 4199; URL = f"http://localhost:{PORT}/"
# The last build that imported the vault's notes: the merge of pull request #16.
BEFORE = "7ba4fc1"
# The first clean-up, which the phones were updated to: the merge of pull request #17.
FIRST_CLEANUP = "c44e28b"

# Made-up text in fixtures/vault-import.json: the vault's notes for Sample Film and Sample Show.
IMPORTED = ["Rewatched it with friends", "Season 2: 6.5", "The cold open", "The second finale"]
STAGED = b'"search_title"'  # in the import's staged rows, which Finish import deletes
TYPED = "Typed in the app by hand"
EDITED = "Saw it on a plane, then again at home."

results = []
def check(name, ok, detail=""):
    results.append(bool(ok)); print(f"{'PASS' if ok else 'FAIL'}  {name}{('  — ' + str(detail)) if detail else ''}", flush=True)

def serve(outdir):
    proc = subprocess.Popen(["npx", "vite", "preview", "--outDir", outdir, "--port", str(PORT), "--strictPort"],
                            cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    time.sleep(3); return proc

def stop(proc):
    os.killpg(proc.pid, signal.SIGTERM); proc.wait(); time.sleep(1)

# Reads every file the app stored in the browser's private file system (the household and cache
# databases and their journals) and says which of the given texts occur in any of them.
SCAN = """async (needles) => {
  const found = {};
  const walk = async (dir) => {
    for await (const [, handle] of dir.entries()) {
      if (handle.kind === 'directory') { await walk(handle); continue; }
      const text = new TextDecoder('latin1').decode(await (await handle.getFile()).arrayBuffer());
      for (const needle of needles) if (text.includes(needle)) found[needle] = (found[needle] || 0) + 1;
    }
  };
  await walk(await navigator.storage.getDirectory());
  return found;
}"""

def stored(page, needles):
    """Which of the texts are in the stored files. Leaves the app first, so its database worker lets go of them."""
    page.goto(URL + "favicon.svg")
    for attempt in range(6):
        page.wait_for_timeout(700)
        try:
            return sorted(page.evaluate(SCAN, needles))
        except Exception as error:
            if attempt == 5: raise error
    return []

profile = tempfile.mkdtemp()
work = Path(tempfile.mkdtemp())
with sync_playwright() as p:
    def launch():
        ctx = p.chromium.launch_persistent_context(profile, executable_path=CHROME, headless=True, accept_downloads=True,
                                                   viewport={"width": 390, "height": 844}, device_scale_factor=2)
        mock(ctx)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)[:200]))
        page.on("console", lambda msg: errors.append(msg.text[:200]) if msg.type == "error" and "ERR_INTERNET_DISCONNECTED" not in msg.text and "probe" not in msg.text else None)
        return ctx, page, errors

    def open_title(page, name):
        page.click("nav >> text=Library"); page.click(f".grid li:has-text('{name}')"); page.wait_for_selector(f"h1:has-text('{name}')")
        page.wait_for_timeout(300)

    def notes(page):
        return [t.strip() for t in page.locator(".note-text").all_inner_texts()]

    def backup(page, name):
        page.click("nav >> text=Settings"); page.click("text=Make a backup")
        with page.expect_download() as info: page.click("button:has-text('Save the file')")
        target = work / name; info.value.save_as(target); return target

    # ---- 1. A phone on the build before: it imports the vault, notes included
    server = serve(build(BEFORE))
    ctx, page, errors = launch()
    page.goto(URL + "#/library"); page.wait_for_selector("h1:has-text('Library')")
    page.click("nav >> text=Settings")
    page.fill("text=First person >> xpath=.. >> input", "Sam"); page.fill("text=Second person >> xpath=.. >> input", "Alex"); page.click("text=Save names")
    page.fill("input[type=password] >> nth=0", "sample-tmdb-key"); page.fill("input[type=password] >> nth=1", "sample-omdb-key")
    page.fill("label.short input", "CA"); page.click("form:has-text('TMDB key') button[type=submit]"); page.wait_for_selector("text=Saved.")
    page.click("text=Import from the vault"); page.wait_for_selector("h1:has-text('Import from the vault')")
    page.set_input_files("input[type=file]", BUNDLE)
    page.wait_for_selector("text=6 watched titles", timeout=10000)
    page.click("button:has-text('Import')")
    # Matching is over once the screen offers another file (see vault_import.py): the word "imported" alone could pass first.
    page.wait_for_function("() => !document.querySelector('progress') && document.querySelector('h2#file')?.textContent.includes('Import another file')",
                           timeout=30000)
    page.wait_for_timeout(800)
    staged_backup = backup(page, "before-update-staged.sqlite")  # the import's staged rows are still in it

    # The household works through the review list and finishes the import, which deletes the staged rows.
    page.click("nav >> text=Settings"); page.click("text=Import from the vault"); page.wait_for_selector("li:has-text('Unclear Rec')")
    page.click("li:has-text('Unclear Rec') >> text=Skip it"); page.wait_for_timeout(500)
    page.click("li:has-text('Lost Film') >> text=Keep it unmatched"); page.wait_for_timeout(500)
    page.click("li:has-text('Obscure Thing') button.option:has-text('Obscure Things Part II')"); page.wait_for_timeout(800)
    for _ in range(3):  # the season-score check stays open, so the review list can still be read afterwards
        page.locator(".checks input[type=checkbox]").first.check(); page.wait_for_timeout(300)
    page.click("text=Finish import"); page.wait_for_selector("text=Import finished.")

    open_title(page, "Sample Film")
    film_before = notes(page)
    check("before: the earlier build imports the vault's note for a film", any("Rewatched it with friends" in t for t in film_before), film_before)
    page.click("text=Add a note"); page.fill(".note-editor textarea", TYPED); page.click("button:has-text('Save note')")
    page.wait_for_function("() => document.querySelectorAll('.note').length === 2")
    open_title(page, "Sample Show")
    show_before = notes(page)
    check("before: and the note, what works and what doesn't for a show",
          len(show_before) == 1 and all(t in show_before[0] for t in ("Season 2: 6.5", "The cold open", "The second finale")), show_before)
    open_title(page, "Twin Title")
    check("before: and a one-line note", notes(page) == ["Saw it on a plane."], notes(page))
    page.click(".note button:has-text('Edit')"); page.fill(".note-editor textarea", EDITED); page.click("button:has-text('Save note')")
    page.wait_for_function(f"() => document.querySelector('.note-text')?.textContent?.includes('then again at home')")

    old_backup = backup(page, "before-update.sqlite")
    raw = old_backup.read_bytes()
    check("before: the import is finished, so the backup holds the notes but no staged rows",
          all(t.encode() in raw for t in IMPORTED) and STAGED not in raw,
          [t for t in IMPORTED if t.encode() not in raw])
    check("before: the backup made before finishing still holds the staged rows", STAGED in staged_backup.read_bytes())
    check("before: and so do the stored files", stored(page, IMPORTED) == sorted(IMPORTED), stored(page, IMPORTED))
    ctx.close(); stop(server)

    # ---- 1b. The first clean-up, on the build the phones were updated to: the staged rows are gone, so it finds nothing
    server = serve(build(FIRST_CLEANUP))
    ctx, page, errors = launch()
    ready = False
    for attempt in range(10):
        # The build before opens first; this one installs, takes over and reloads the page.
        page.goto(URL); page.wait_for_selector("nav.tabs", timeout=30000)
        page.click("nav >> text=Settings"); page.click("text=Import from the vault")
        try:
            page.wait_for_selector(".checks li:has-text('The season scores are not kept.')", timeout=8000); ready = True; break
        except Exception:
            page.wait_for_timeout(3000)
    check("first clean-up: the build the phones were updated to opens", ready)
    open_title(page, "Sample Film")
    check("first clean-up: it finds nothing to go by, so the imported note is still there", any("Rewatched it with friends" in t for t in notes(page)), notes(page))
    page.click("nav >> text=Settings"); page.wait_for_selector("h1:has-text('Settings')"); page.wait_for_timeout(500)
    check("first clean-up: and Your history shows no number, as on the phones", page.locator("#vault-notes-removed").count() == 0)
    ctx.close(); stop(server)

    # ---- 2. The update: the installed app opens on the new build
    server = serve(dist())
    ctx, page, errors = launch()
    opened = False
    for attempt in range(10):
        # The old build opens first; the new one installs, takes over and reloads the page.
        page.goto(URL); page.wait_for_selector("nav.tabs", timeout=30000)
        page.click("nav >> text=Settings")
        try:
            page.wait_for_selector("#vault-notes-removed", timeout=8000); opened = True; break
        except Exception:
            page.wait_for_timeout(3000)
    check("update: the new build opens and removes the notes", opened)
    removed = page.inner_text("#vault-notes-removed") if opened else ""
    check("update: Settings says how many, in plain words", removed.startswith("2 notes imported from the vault were removed from this phone."), removed)
    page.screenshot(path=str(SHOTS / "notes-removed.png"), full_page=True)

    open_title(page, "Sample Film")
    check("update: a film's imported note is gone and the one typed in the app stays", notes(page) == [TYPED], notes(page))
    open_title(page, "Sample Show")
    check("update: a show's imported note is gone", notes(page) == [] and all(page.locator(f"text={t}").count() == 0 for t in IMPORTED), notes(page))
    open_title(page, "Twin Title")
    check("update: an imported note edited since is the household's own, and stays", notes(page) == [EDITED], notes(page))

    page.goto(URL + "#/import"); page.wait_for_selector("h1:has-text('Import from the vault')"); page.wait_for_timeout(500)
    season = page.locator(".checks li:has-text('per-season scores')")
    check("update: the review list keeps the check but no longer quotes the season scores",
          season.count() == 1 and "The season scores are not kept." in season.inner_text() and page.locator("text=Season 1: 8.0").count() == 0,
          season.inner_text() if season.count() else "")

    found = stored(page, IMPORTED)
    check("update: none of the removed text is left in the stored files", found == [], found)
    kept = stored(page, [TYPED, EDITED])
    check("update: the same scan does see the notes that stayed", kept == sorted([TYPED, EDITED]), kept)

    page.goto(URL + "#/settings"); page.wait_for_selector("h1:has-text('Settings')")
    after = backup(page, "after-update.sqlite").read_bytes()
    check("update: a new backup holds none of the removed text, and the notes that stayed", not any(t.encode() in after for t in IMPORTED)
          and TYPED.encode() in after and EDITED.encode() in after)

    # ---- 3. The backup made before the update is cleaned as it comes in
    page.click("nav >> text=Settings")
    page.set_input_files("#combine input[type=file]", str(old_backup))
    page.wait_for_function("() => !document.querySelector('#combine')?.textContent?.includes('Reading the backup')")
    text = page.inner_text("#combine")
    check("combine: the earlier backup adds nothing, so the notes do not come back",
          "Nothing new: this phone already has everything" in text and page.locator("#combine button:has-text('Combine')").count() == 0, text)
    check("combine: and none of its text is in the stored files", stored(page, IMPORTED) == [])
    page.goto(URL + "#/settings"); page.wait_for_selector("h1:has-text('Settings')")
    page.set_input_files("#combine input[type=file]", str(staged_backup))
    page.wait_for_function("() => !document.querySelector('#combine')?.textContent?.includes('Reading the backup')")
    text = page.inner_text("#combine")
    check("combine: nor does the backup that still had the staged rows",
          "Nothing new: this phone already has everything" in text and stored(page, IMPORTED) == [], text)

    page.goto(URL + "#/settings"); page.wait_for_selector("h1:has-text('Settings')")
    page.set_input_files("section:has(#backup) .panel:has-text('Restore from a backup file') input[type=file]", str(old_backup))
    page.click("button:has-text('Restore')"); page.click("button:has-text('Tap again')")
    page.wait_for_selector("text=/Restored \\d+ title/")
    open_title(page, "Sample Film")
    film_restored = notes(page)
    open_title(page, "Sample Show")
    show_restored = notes(page)
    open_title(page, "Twin Title")
    check("restore: the earlier backup comes back without the imported notes, and with the others",
          film_restored == [TYPED] and show_restored == [] and notes(page) == [EDITED], [film_restored, show_restored, notes(page)])
    found = stored(page, IMPORTED)
    check("restore: and none of the removed text is in the stored files", found == [], found)
    check("no page errors", not errors, errors[:3])
    ctx.close(); stop(server)

print(f"\n{sum(results)} of {len(results)} checks passed")
sys.exit(0 if all(results) else 1)
