# CLAUDE.md — Household Media Tracker and Recommender

A local-first web app for a two-person household: track what they watch, and
pick what to watch next. Svelte 5 and TypeScript, built with Vite, installed
from GitHub Pages as a home-screen app on two phones: a Galaxy S24 (Chrome)
and an iPhone 14 (Safari). All household data lives on the phones. This
repository and the public site hold none of it.

## How we work

- The owner tests on the phones and merges. Work on a branch and open one pull
  request per change; never push to `main`. Merging redeploys the site
  (`.github/workflows/pages.yml`), and the installed apps update themselves.
- Before opening a pull request, run `npm run check`, `npm test`, and the
  browser tests the change touches (all of them when shared code changes). Say
  in the pull request what ran and how many checks passed.
- The product spec, its decisions and the build-status table are in a Claude
  doc, linked from the project instructions (ask for the link if you don't
  have it). After a merge, update the build status there.
- Results from the phones (Device check, Recommendation check, Picks compared)
  arrive as pasted text. Record them in the spec, not in this repository.
- `docs/status.md` lists what is waiting on someone. Keep it current.

## Rules that don't bend

- Keys (TMDB, OMDb) are typed into the app and stay on the device: never in
  commits, logs, backups or test output.
- No household data here or on the site: no titles, ratings, names or exports
  from the phones or the household's vault.
- Test against hand-written sample data shaped like the documented responses.
  Never paste or save live TMDB or OMDb responses.
- TMDB terms: non-commercial use, TMDB data deleted after six months without a
  refresh, and the attribution on the About page.
- The household's Obsidian vault is a separate, private repository, and
  read-only. Its own CLAUDE.md describes the vault, not this app.
  `tools/convert_vault.py` is the only code that reads it.
- The app shares the `bloopbop.github.io` address with the Screening Room
  companion (`Bloopbop/screening-room`), so the browser treats both as one site.
  Keep storage names (OPFS files, IndexedDB databases, caches) unique to this
  app, never clear site-wide storage, and keep the service worker scoped to
  this app's path.
- Keep personal names, email addresses and phone numbers out of code, tests and
  commits. Tests use made-up people (Alex and Sam).

## Commands

```bash
npm install
npm run dev                             # development server
npm run check                           # svelte-check and TypeScript
npm test                                # unit tests (vitest)
npm run build                           # production build in dist/
python3 -m unittest discover -s tools   # vault converter tests
python3 tests/e2e/<test>.py /tmp/shots  # browser tests: see tests/e2e/README.md
```

## Where things are

- `src/lib/db.worker.ts`, `schema.ts`, `repo.ts`: SQLite (WebAssembly, on the
  browser's private file system) in a worker. `household.db` holds the
  records and is the only file in a backup; `cache.db` holds fetched data and
  is rebuilt by refreshing. Schema changes are new entries at the end of the
  ordered migration lists in `schema.ts`; never edit an applied one.
- `src/lib/backup.ts`, `merge.ts`: backup, restore, and Combine with the other
  phone. Newer ratings, statuses and title details win; watches, episode
  check-offs, notes and signals are added; the later answer to a month's pulse
  wins; nothing is deleted.
- `src/lib/gateway/`: the TMDB, OMDb and TVmaze clients, rate limits, poster
  caching, the candidate pool, and the episode lists (`episodes.ts`).
- `src/lib/episodes.ts`: episodes and check-offs. A check-off is a watch with an
  `episode_id`; everything that reasons about a title as a whole leaves those
  out. What a check-off means, the next episode, progress, and the statements
  that write them.
- For you is shelves (`components/Shelf.svelte`), after the Library app's: the
  picks in the slate's order on Tonight, Up next and More picks
  (`src/lib/rec/shelves.ts`), one open under its shelf with its reactions.
  To rate (`src/lib/torate.ts`, `ToRateShelf.svelte`) lists titles watched in
  the last 60 days, by hand or with Seen it, with no rating that counts for the
  mode; rating one there is a quiet write (`rateWatched`), like a reaction.
  Instrument Serif (headings) is self-hosted in `src/assets/fonts`.
- `src/lib/continue.ts`: the Continue row on For you (`ContinueRow.svelte`):
  which series each mode lists, from their statuses and episodes. A series is
  in progress when someone has it set to Watching, as the recommender assumes.
- `src/lib/rec/`: the recommender. Features and profile, scoring, ranked lists
  that mix the recommender with review scores alone (`interleave.ts`),
  reactions and their effects (`reactions.ts`, `feedback.ts`), the offline
  check (`backtest.ts`) and Picks compared (`compare.ts`).
- `src/lib/rec/checkin.ts`, `review.ts`, `modelstate.ts`: the monthly check-in
  (the quality loop). `checkin.ts` has the metrics, the targets and the
  triggers' decisions, pure; `review.ts` runs the job on the first launch of a
  month (backtest per mode, plus what the slates and signals logged) and saves
  it in `cqi_review`, with what the triggers decided. A setting a trigger
  changes is a row in `model_state` (`modelstate.ts`), kept per phone: Combine
  leaves it and `cqi_review` alone. Built so far: trigger 1 searches the
  balance of the content, collaborative and quality parts near the weights in
  force (`backtest.ts`, `searchWeights`) after 25 new ratings, a low lift or low
  satisfaction, adopts one 0.02 better on fresh draws, and undoes it at the next
  check-in if the lift fell (a `model_state` row per part); the score
  calibration (`calibration.ts`), a logistic per rater fitted on the picks
  tests' hidden titles, is refit after 10 new ratings and by trigger 9 when the
  picks watched were liked 15 points more or less often than it predicted
  (rows per rater; nothing ranks by it until the stage 2 veto); trigger 5 moves the
  relevance weight of the picks' diversity step, from the fourth review on and
  after two months in a row; trigger 6, on the same terms, moves how many of
  the 20 picks are exploratory (2 to 6, from 4; `engine.ts`,
  `explorePositions`); trigger 8, on the same terms, rests a title after
  3 days shown without a reaction instead of 5 (`feedback.ts`) while the picks
  go stale, and gathers the candidates again (`job.ts`, `applyReview`);
  trigger 10 (data health, any month) has the daily
  refresh (`gateway/refresh.ts`) fetch missing and out-of-date details first
  and the check-in card offer Refresh now; trigger 11 (any month) offers a
  sweep of well-known titles to mark as seen (`sweep.ts`, `views/Sweep.svelte`),
  at most one a month, its done marker a device-only setting.
- `src/lib/rec/pulse.ts`, `src/components/CheckInCard.svelte`: the monthly pulse
  (each person's 1-to-5 answer, the `pulse` table, which Combine merges) and the
  card on For you that opens the check-in until it is marked done. The done
  marker is a device-only setting. The satisfaction score is not stored: it is
  worked out when shown, from the review's mean rating and the answers as they
  stand (`checkin.ts`).
- `src/views/`: the screens. `src/lib/routes.ts`: the hash routes.
- `tools/convert_vault.py`: the one-time vault converter (Python, no
  dependencies).
- `docs/phase-0-checklist.md`: the phone set-up and device checks.
