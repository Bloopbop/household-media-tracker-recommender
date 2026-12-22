# Browser tests

End-to-end tests of the built app in a real browser, using Playwright for
Python. They stand in for TMDB, OMDb and TVmaze with hand-written responses,
so no live service is called and no key is needed. Each test builds the app,
serves the build with `vite preview` on port 4199, and prints one PASS or FAIL
line per check. It exits non-zero if any check fails.

```bash
pip install playwright        # once; add --break-system-packages where pip asks
python3 tests/e2e/library.py /tmp/shots        # screenshots go in the folder named
python3 tests/e2e/recommender.py /tmp/shots /path/to/dist   # optional: reuse a build
```

Run them from the repository root, one at a time (they share the port). They
use Google Chrome at `CHROME_PATH`, or `/usr/bin/google-chrome`, or else
Playwright's own Chromium (`python3 -m playwright install chromium`).

| Test | Checks | What it covers |
| --- | --- | --- |
| `library.py` | 49 | Upgrade from the last phase 0 build (built from git), search, ratings, status (Watched opens the watch form), watches, the library's filters, offline use, backup and restore, the six-month purge, the poster cache's name (the old one deleted once, never again) |
| `vault_import.py` | 34 | Importing the converted vault (`fixtures/vault-import.json`, from a made-up vault), the review list, that the vault's notes are not imported, the shared-ratings review |
| `vault_notes.py` | 24 | Updating a phone through the builds the real phones went through (built from git): the build that imported the vault's notes, with the import finished; the first clean-up, which finds nothing once Finish import has deleted the staged rows; then the fix, which removes the notes and keeps the others, leaves none of the removed text in the stored files, and cannot be undone by an older backup through Combine or Restore |
| `share.py` | 24 | Sharing and saving backups where browsers refuse a database file |
| `change_match.py` | 14 | Changing a title's match, and review scores following the new match |
| `recommender.py` | 150 | For you: the candidate pool, the shelves (Tonight, Up next, More picks in the slate's order, the open pick, flagged exploratory picks, availability badges), picks, reasons and Why this?, the streaming services page and what Settings lists, whose phone this is (that person's picks and Together), reactions and undo, the recommendation check, Picks compared, and the monthly check-in (relaunched on the first of each of the next seven months): the card on For you, the pulse taps and the satisfaction score, the chance level beside the picks tests, Done and Hide, the three baseline months (the first fitting the score calibration), the fourth and fifth reviews' weight update (the balance of the parts in force), variety trigger (the relevance weight against two months in a row of numbers, each run again without moving it twice) exploration trigger (the exploratory places in force) and staleness trigger (titles rest after 3 days shown without a reaction after two stale months in a row), the picks shown that nobody opened or reacted to and data health in every review and, with the cache cleared and the next month opened offline, its Refresh now prompt, then many picks marked Seen it and the next month's sweep (the offer, the list, marking titles seen with and without a rating, Done), the backup reminder, what a backup keeps (each person's calibration counting the ratings rated together), then the To rate shelf (the picks marked Seen it without a rating, rating one there with Undo and Not now, today's picks left as they were, and who else it leaves asking) |
| `combine.py` | 16 | Two browser profiles as the two phones, combining each other's backups, including the monthly check-in answers |
| `episodes.py` | 53 | Episode lists from TVmaze, checking off for both people, each person and a whole season, offline use, the daily refresh through TVmaze's list of changes, a series TVmaze does not list, what the backup holds, the Continue shelf on For you (the next episode and the progress bar) |

Every check counts. When a change alters something a test looks for, update
the test in the same pull request and say so.

## Running on another day

The ranked places on For you are mixed afresh each day, so no check in
`recommender.py` may depend on the date. To see that none does, run it as if it
were another day. `E2E_DATE` moves the browser's `Date` and the dates of the
sample household to noon on that day; timers and the real clock do not move.

```bash
E2E_DATE=2027-01-15 python3 tests/e2e/recommender.py /tmp/shots
```
