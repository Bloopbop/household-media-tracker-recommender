# Household Media Tracker and Recommender

A private, local-first app for two people to track what they watch and decide
what to watch next. All household data stays on the device.

**Status: phase 2.** The library works: add titles by search or by name, rate
them (an agreed rating plus personal ones), track status, notes and watches,
import the household's Obsidian vault, review the shared ratings person by
person, and make or restore backups. A series page lists its episodes (from
TVmaze) to check off. The app opens on recommendations, laid out as shelves:
Continue, the series each person, or the two together, are in the middle of,
with the next episode to watch; up to 20 picks for each person and for the two
together, in the recommender's order on Tonight, Up next and More picks; and To
rate, titles watched lately that still need a rating. Tapping a pick opens it
under its shelf, with a one-line reason, four reactions and Details (the "Why
this?" breakdown). Settings → Picks compared judges the recommender against
review scores alone, and Combine with the other phone shares data between the
two phones until they sync.

## Recommendations

The recommender runs on the device and works offline from the last saved
picks. When online, it gathers up to 3,000 candidates from TMDB each week
(titles TMDB links to the ones you rated highly, searches on your favourite
genres, themes and people, trending titles, your streaming services and the
vault's recommendations) and fetches their details in the background. Each
pick's score blends four parts: how close it is to what you liked, whether TMDB
recommends it alongside titles you liked, review and audience scores, and
(later) the other person's rating; then it is adjusted for where you can watch
it. Four of the 20 places hold exploratory picks.

Settings → Recommendation check runs the backtest that decides whether phase 2
passes: it hides a fifth of your ratings, rebuilds the recommender without
them, and compares its ranking with review scores alone. Its copied results are
numbers only.

On the first launch of each month the app runs that backtest again for Alex, Sam
and Together, adds up what the month's slates and reactions came to (how many
different titles were shown, the genre mix, how many picks were already seen,
how fresh the stored data is), and saves it. Settings → Monthly check-in shows
each number beside its target and the size of the sample behind it, and, for
the picks tests, what a random order of the same list would score. A card on
For you opens it. Each of you answers one question there, how well the month's
picks fit you, with one tap from 1 to 5; those answers and the mean rating of the
picks you watched make the satisfaction score. The check-in also reminds you to
make a backup. It changes nothing in the recommender.

## Importing the Obsidian vault

1. Convert the vault on a computer (Python 3.8 or later, no packages needed):

   ```bash
   python3 tools/convert_vault.py /path/to/obsidian_tvmovies --out ./import
   ```

   This writes four CSV files to read, plus `vault-import.json`, which holds
   the same rows in one file. The converter never writes inside the vault.
2. Move `vault-import.json` to the phone, then in the app go to
   Settings → Import from the vault and choose it.
3. The app matches each title to TMDB, accepting only unambiguous matches.
   Anything else waits in a list for you to choose, and the converter's
   checklist appears below it.

Importing fills gaps and never overwrites: ratings and statuses already in the
app are kept. The vault's notes are not imported, and no copy of their text is
kept: the app removed those it had imported earlier. Each title remembers the
vault file it came from, so importing an updated vault later adds only what is
new.

The phase 0 device check is still in the app under Settings → Device check; see
[docs/phase-0-checklist.md](docs/phase-0-checklist.md).

## How it is built

- Svelte and TypeScript, built with Vite into a static site.
- Installable as a home-screen app, with a service worker for offline use.
- SQLite compiled to WebAssembly, stored on the browser's private file system,
  running in a worker.
- Deployed to GitHub Pages by the workflow in `.github/workflows/pages.yml`.

## Keys and privacy

The app talks to TMDB, OMDb and TVmaze directly from the browser. API keys are
typed into the app and saved in the device's own database. They are never
committed to this repository and never sent anywhere except to the service they
belong to. A Content-Security-Policy in the built page limits network access to
those services. Backups leave out the keys and this device's own records.

## Storage

- `household.db`: the household's records. The source of truth, and the only
  file in a backup. It holds each followed series' episodes (season, number and
  air date only) and the episodes checked off, the monthly check-in's results,
  and each person's answer to its question.
- `cache.db`: data fetched from TMDB, OMDb and TVmaze (episode lists), and the
  recommender's candidates and features built from it. Disposable; rebuilt by
  refreshing. TMDB data is deleted once it reaches six months without a
  refresh, as TMDB's API terms require. Posters are cached by the service
  worker for 170 days.
- Saved picks (slates) live in `household.db` for the monthly quality check, are
  deleted after 120 days, and are left out of backups because they are rebuilt
  from the data.

Tests use hand-written sample data shaped like the services' documented
responses; no live service data is kept in this repository.

## Development

Requires Node 22.

```bash
npm install
npm run dev      # local development server
npm run check    # type checks
npm test         # unit tests
python3 -m unittest discover -s tools   # converter tests
npm run build    # production build in dist/
npm run preview  # serve the production build locally
```

## Data credits

This application uses TMDB and the TMDB APIs but is not endorsed, certified, or
otherwise approved by TMDB.

Streaming availability data is provided by JustWatch. Episode data comes from
[TVmaze](https://www.tvmaze.com), licensed CC BY-SA 4.0. Review scores come from
the OMDb API.
