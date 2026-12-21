// Database schemas, as ordered migrations. A database's PRAGMA user_version
// is the number of migrations already applied to it.
//
// household.db is the household's own record: the source of truth, and the
// only file that is backed up. cache.db holds data fetched from outside
// services; it can be deleted at any time and is rebuilt by refreshing.

// Migration 7 removes the notes the vault import used to make. The importer
// wrote each one as a note by both people ('US'), stamped with the same time
// as its import row. Its text was the vault's notes, then "What works: ..."
// and "What doesn't: ...", whichever were not empty, each trimmed and joined
// by blank lines. A note matches if either its time or its text matches the
// import row of its title. So a note typed in the app never matches, and
// neither does an imported note edited since: by then the text is the
// household's own. SQLite's trim takes the characters to strip, standing in
// for JavaScript's trim().
const SPACE = "' ' || char(9, 10, 11, 12, 13, 160, 65279)";
const VAULT_TEXT = (key: string) => `trim(json_extract(r.data, '$.${key}'), ${SPACE})`;
const VAULT_NOTE_TEXT = `concat_ws(char(10) || char(10),
      nullif(${VAULT_TEXT('notes')}, ''),
      CASE WHEN ${VAULT_TEXT('what_works')} <> '' THEN 'What works: ' || ${VAULT_TEXT('what_works')} END,
      CASE WHEN ${VAULT_TEXT('what_doesnt')} <> '' THEN 'What doesn''t: ' || ${VAULT_TEXT('what_doesnt')} END)`;
const IMPORTED_NOTE = `author = 'US' AND (
      EXISTS (SELECT 1 FROM import_row r
               WHERE r.title_id = title_note.title_id AND r.row_type = 'library' AND r.state = 'imported'
                 AND r.updated_at = title_note.updated_at)
      OR EXISTS (SELECT 1 FROM import_row r
                  WHERE r.title_id = title_note.title_id AND r.row_type = 'library'
                    AND title_note.text <> ''
                    AND CASE WHEN json_valid(r.data) THEN title_note.text = ${VAULT_NOTE_TEXT} ELSE 0 END))`;

// Migration 8 removes the imported notes that migration 7 could not recognise.
// Migration 7 found them through their import rows, and Finish import deletes
// those, as it did on the phones. What outlives the import rows is the time:
// the importer wrote a title's note in one step with the title itself (when the
// import made it), its imported viewing (a watch event from 'vault') and the
// vault's rating, all stamped with the same millisecond. So a note by both of
// you is imported if its time is the time of one of those, on its own title. A
// note typed in the app, or an imported note saved again since, has its own time.
const IMPORTED_NOTE_BY_TIME = `author = 'US' AND (
      EXISTS (SELECT 1 FROM watch_event w
               WHERE w.title_id = title_note.title_id AND w.source = 'vault' AND w.created_at = title_note.updated_at)
      OR EXISTS (SELECT 1 FROM title t
                  WHERE t.id = title_note.title_id AND t.source = 'vault' AND t.created_at = title_note.updated_at)
      OR EXISTS (SELECT 1 FROM rating r
                  WHERE r.title_id = title_note.title_id AND r.source = 'vault' AND r.rated_at = title_note.updated_at))`;

/**
 * SQLite leaves deleted text in a file's unused space until the file is
 * rebuilt. Migrations 7 and 8 delete text that is promised to leave no trace,
 * so a file brought from before migration 8 up to it or past it is rebuilt
 * (VACUUM) once, by the worker.
 */
export const REBUILD_FILE_AT = 8;

export const HOUSEHOLD_MIGRATIONS: string[] = [
  // 1. Phase 0 device check. Devices that ran it already have these tables.
  `
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS spike_boot (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    at         TEXT    NOT NULL,
    online     INTEGER NOT NULL,
    standalone INTEGER NOT NULL
  );
  `,

  // 2. Phase 1 library.
  `
  CREATE TABLE profile (
    id   TEXT PRIMARY KEY CHECK (id IN ('A', 'B')),
    name TEXT NOT NULL
  );
  INSERT INTO profile (id, name) VALUES ('A', 'A'), ('B', 'B');

  CREATE TABLE title (
    id              TEXT PRIMARY KEY,
    kind            TEXT NOT NULL CHECK (kind IN ('movie', 'series')),
    name            TEXT NOT NULL,
    year            INTEGER,
    tmdb_id         INTEGER,
    tmdb_checked_at INTEGER,
    imdb_id         TEXT,
    tvmaze_id       INTEGER,
    source          TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX title_tmdb ON title (kind, tmdb_id) WHERE tmdb_id IS NOT NULL;
  CREATE INDEX title_imdb ON title (imdb_id) WHERE imdb_id IS NOT NULL;

  CREATE TABLE rating (
    rater    TEXT NOT NULL CHECK (rater IN ('A', 'B', 'US')),
    title_id TEXT NOT NULL REFERENCES title (id) ON DELETE CASCADE,
    score    REAL NOT NULL CHECK (score >= 1 AND score <= 10 AND score * 2 = CAST(score * 2 AS INTEGER)),
    rated_at INTEGER NOT NULL,
    source   TEXT NOT NULL,
    PRIMARY KEY (rater, title_id)
  );
  CREATE INDEX rating_title ON rating (title_id);

  CREATE TABLE title_state (
    profile_id    TEXT NOT NULL REFERENCES profile (id),
    title_id      TEXT NOT NULL REFERENCES title (id) ON DELETE CASCADE,
    status        TEXT CHECK (status IN ('watchlist', 'watching', 'watched', 'dropped', 'not_interested')),
    would_rewatch INTEGER NOT NULL DEFAULT 0 CHECK (would_rewatch IN (0, 1)),
    updated_at    INTEGER NOT NULL,
    PRIMARY KEY (profile_id, title_id)
  );
  CREATE INDEX title_state_title ON title_state (title_id);

  CREATE TABLE watch_event (
    id           TEXT PRIMARY KEY,
    title_id     TEXT NOT NULL REFERENCES title (id) ON DELETE CASCADE,
    episode_id   TEXT,
    participants INTEGER NOT NULL CHECK (participants IN (1, 2, 3)),
    watched_on   TEXT,
    completion   REAL NOT NULL DEFAULT 1 CHECK (completion >= 0 AND completion <= 1),
    is_rewatch   INTEGER NOT NULL DEFAULT 0 CHECK (is_rewatch IN (0, 1)),
    source       TEXT NOT NULL,
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX watch_event_title ON watch_event (title_id);

  CREATE TABLE title_note (
    id         TEXT PRIMARY KEY,
    title_id   TEXT NOT NULL REFERENCES title (id) ON DELETE CASCADE,
    author     TEXT NOT NULL CHECK (author IN ('A', 'B', 'US')),
    text       TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX title_note_title ON title_note (title_id);
  `,

  // 3. Phase 1 vault import. source_ref ties a title to the vault note it
  // came from, so importing an updated vault adds only what is new.
  `
  ALTER TABLE title ADD COLUMN source_ref TEXT;
  CREATE INDEX title_source_ref ON title (source_ref) WHERE source_ref IS NOT NULL;

  CREATE TABLE pool_seed (
    id              TEXT PRIMARY KEY,
    kind            TEXT NOT NULL CHECK (kind IN ('movie', 'series')),
    name            TEXT NOT NULL,
    year            INTEGER,
    tmdb_id         INTEGER,
    tmdb_checked_at INTEGER,
    source          TEXT NOT NULL,
    source_ref      TEXT,
    match_score     TEXT,
    added_at        INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX pool_seed_tmdb ON pool_seed (kind, tmdb_id) WHERE tmdb_id IS NOT NULL;
  CREATE INDEX pool_seed_source_ref ON pool_seed (source_ref) WHERE source_ref IS NOT NULL;

  CREATE TABLE import_row (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    batch      TEXT NOT NULL,
    row_type   TEXT NOT NULL CHECK (row_type IN ('library', 'candidate', 'not_interested')),
    source_ref TEXT NOT NULL UNIQUE,
    data       TEXT NOT NULL,
    state      TEXT NOT NULL CHECK (state IN ('pending', 'imported', 'review', 'skipped')),
    title_id   TEXT,
    reason     TEXT,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX import_row_state ON import_row (state);

  CREATE TABLE import_check (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    batch      TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    title      TEXT NOT NULL,
    issue      TEXT NOT NULL,
    detail     TEXT NOT NULL,
    done       INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
    updated_at INTEGER NOT NULL,
    UNIQUE (source_ref, issue)
  );

  CREATE TABLE import_skip (
    source_ref TEXT PRIMARY KEY,
    skipped_at INTEGER NOT NULL
  );
  `,

  // 4. Phase 2 recommendations. A slate is one saved list of picks for a mode
  // (A, B, or US for Together). Slates are rebuilt from the data, are left out
  // of backups, and are deleted after 120 days, inside TMDB's six-month limit.
  `
  CREATE TABLE slate (
    id            TEXT PRIMARY KEY,
    mode          TEXT NOT NULL CHECK (mode IN ('A', 'B', 'US')),
    model_version TEXT NOT NULL,
    weights       TEXT NOT NULL,
    built_from    TEXT NOT NULL,
    stats         TEXT NOT NULL,
    created_at    INTEGER NOT NULL
  );
  CREATE INDEX slate_mode ON slate (mode, created_at);

  CREATE TABLE slate_item (
    slate_id      TEXT NOT NULL REFERENCES slate (id) ON DELETE CASCADE,
    rank          INTEGER NOT NULL,
    title_key     TEXT NOT NULL,
    title_id      TEXT,
    score         REAL NOT NULL,
    content       REAL,
    collaborative REAL,
    quality       REAL,
    partner       REAL,
    availability  REAL NOT NULL,
    exploratory   INTEGER NOT NULL DEFAULT 0 CHECK (exploratory IN (0, 1)),
    rewatch       INTEGER NOT NULL DEFAULT 0 CHECK (rewatch IN (0, 1)),
    reserve       INTEGER NOT NULL DEFAULT 0 CHECK (reserve IN (0, 1)),
    reason        TEXT NOT NULL,
    evidence      TEXT NOT NULL,
    PRIMARY KEY (slate_id, rank)
  );
  CREATE INDEX slate_item_key ON slate_item (title_key);

  CREATE TABLE signal (
    id        TEXT PRIMARY KEY,
    at        INTEGER NOT NULL,
    mode      TEXT NOT NULL CHECK (mode IN ('A', 'B', 'US')),
    type      TEXT NOT NULL,
    title_key TEXT,
    title_id  TEXT,
    slate_id  TEXT,
    rank      INTEGER,
    session   TEXT
  );
  CREATE INDEX signal_at ON signal (at);
  CREATE INDEX signal_key ON signal (title_key, type);
  `,

  // 5. Phase 2 reactions. Each slate mixes picks from the recommender and from
  // review scores alone; arm records which one placed a pick ('model',
  // 'reviews' or 'explore'), on the pick and on every signal about it, so
  // reactions can be credited after the slate itself is gone.
  `
  ALTER TABLE slate_item ADD COLUMN arm TEXT;
  ALTER TABLE signal ADD COLUMN arm TEXT;
  CREATE INDEX signal_mode ON signal (mode, type, at);
  `,

  // 6. Phase 3 episodes. The episodes of a followed series, as TVmaze lists
  // them: only the season, the number and the air date. An episode's id is its
  // code within the series ('s1e3'), so two phones that fetched the same show
  // agree on it with no mapping. Checking an episode off is a watch_event with
  // that episode_id; those rows belong to the episode, not to the title as a
  // whole. Specials have no number and are not kept.
  `
  CREATE TABLE episode (
    title_id TEXT NOT NULL REFERENCES title (id) ON DELETE CASCADE,
    id       TEXT NOT NULL,
    season   INTEGER NOT NULL,
    number   INTEGER NOT NULL,
    airdate  TEXT,
    PRIMARY KEY (title_id, id)
  );
  CREATE INDEX watch_event_episode ON watch_event (title_id, episode_id) WHERE episode_id IS NOT NULL;
  `,

  // 7. The notes the vault import made are removed, and the importer no longer
  // makes them. The same text was also kept with the import (the staged rows,
  // and the season-score lines of the review list): that is blanked too. How
  // many notes went is kept on this device, for Settings to say. A restore or a
  // combine brings an older file up to this migration before it uses it, so an
  // old backup cannot bring the notes back.
  `
  INSERT INTO settings (key, value)
    SELECT 'vault_notes_removed', CAST(n AS TEXT)
      FROM (SELECT COUNT(*) AS n FROM title_note WHERE ${IMPORTED_NOTE})
     WHERE n > 0
  ON CONFLICT (key) DO UPDATE SET value = excluded.value;
  DELETE FROM title_note WHERE ${IMPORTED_NOTE};
  UPDATE import_row SET data = json_set(data, '$.notes', '', '$.what_works', '', '$.what_doesnt', '')
   WHERE row_type = 'library' AND json_valid(data);
  UPDATE import_check SET detail = '' WHERE issue = 'per-season scores in the notes';
  `,

  // 8. The imported notes that migration 7 missed, found by their time (see
  // IMPORTED_NOTE_BY_TIME). The count adds to what migration 7 removed.
  `
  INSERT INTO settings (key, value)
    SELECT 'vault_notes_removed', CAST(n AS TEXT)
      FROM (SELECT COUNT(*) AS n FROM title_note WHERE ${IMPORTED_NOTE_BY_TIME})
     WHERE n > 0
  ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(settings.value AS INTEGER) + CAST(excluded.value AS INTEGER) AS TEXT);
  DELETE FROM title_note WHERE ${IMPORTED_NOTE_BY_TIME};
  `,

  // 9. Phase 3 monthly check-in. One row per month reviewed, holding what the
  // metrics job found as JSON (see rec/checkin.ts). It is household data, so a
  // backup keeps it; Combine leaves it alone, since each phone reviews its own
  // copy of the data.
  `
  CREATE TABLE cqi_review (
    month      TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    metrics    TEXT NOT NULL
  );
  `,

  // 10. The monthly pulse (spec, section 4): one tap, 1 to 5, per person and
  // month, on the check-in card. It is the explicit signal behind the
  // satisfaction score. Household data: a backup keeps it, and Combine adds the
  // other phone's taps, the later answer to a month winning.
  `
  CREATE TABLE pulse (
    month       TEXT NOT NULL,
    profile_id  TEXT NOT NULL REFERENCES profile (id),
    score       INTEGER NOT NULL CHECK (score >= 1 AND score <= 5),
    answered_at INTEGER NOT NULL,
    PRIMARY KEY (month, profile_id)
  );
  `,

  // 11. The recommender's settings that a monthly review changed (spec, section
  // 4: model_state): one row each time a trigger changes one, keyed by the month
  // reviewed, with the value from then on and the one before, for rollback. A
  // setting with no row has its starting value (rec/modelstate.ts). Household
  // data, so a backup keeps it; Combine leaves it alone, like the reviews that
  // made it, since each phone reviews its own copy of the data.
  `
  CREATE TABLE model_state (
    month      TEXT NOT NULL,
    setting    TEXT NOT NULL,
    value      REAL NOT NULL,
    previous   REAL NOT NULL,
    trigger    INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (month, setting)
  );
  `,
];

export const CACHE_MIGRATIONS: string[] = [
  `
  CREATE TABLE cache.tmdb_title (
    key        TEXT PRIMARY KEY,
    data       TEXT NOT NULL,
    region     TEXT,
    fetched_at INTEGER NOT NULL
  );
  CREATE TABLE cache.omdb_rating (
    imdb_id    TEXT PRIMARY KEY,
    data       TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  );
  CREATE TABLE cache.fetch_failure (
    source      TEXT NOT NULL,
    key         TEXT NOT NULL,
    attempts    INTEGER NOT NULL,
    retry_after INTEGER NOT NULL,
    last_error  TEXT NOT NULL,
    PRIMARY KEY (source, key)
  );
  CREATE TABLE cache.gateway_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,

  // 2. TMDB matches offered for import rows that need a person to choose.
  `
  CREATE TABLE cache.import_match (
    row_id     INTEGER PRIMARY KEY,
    data       TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  );
  `,

  // 3. Phase 2. title_feature: what the recommender needs from each cached
  // TMDB record, kept small so scoring never parses the full records. pool:
  // candidate titles and where they came from. provider: the region's
  // services. omdb_wanted: the best-scoring candidates, which get review
  // scores from OMDb within the daily allowance.
  `
  CREATE TABLE cache.title_feature (
    key        TEXT PRIMARY KEY,
    version    INTEGER NOT NULL,
    data       TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  );
  CREATE TABLE cache.pool (
    key       TEXT PRIMARY KEY,
    kind      TEXT NOT NULL,
    tmdb_id   INTEGER NOT NULL,
    sources   TEXT NOT NULL,
    rank      REAL NOT NULL,
    listed_at INTEGER NOT NULL
  );
  CREATE TABLE cache.provider (
    region     TEXT NOT NULL,
    id         INTEGER NOT NULL,
    name       TEXT NOT NULL,
    logo_path  TEXT,
    priority   INTEGER NOT NULL,
    fetched_at INTEGER NOT NULL,
    PRIMARY KEY (region, id)
  );
  CREATE TABLE cache.omdb_wanted (
    key     TEXT PRIMARY KEY,
    imdb_id TEXT NOT NULL,
    rank    INTEGER NOT NULL
  );
  `,

  // 4. Phase 3. tvmaze_show: a show and its episode list as TVmaze gave them.
  // updated is TVmaze's own time of the show's last change, in seconds, which
  // the daily updates list is compared with.
  `
  CREATE TABLE cache.tvmaze_show (
    id         INTEGER PRIMARY KEY,
    data       TEXT NOT NULL,
    updated    INTEGER NOT NULL DEFAULT 0,
    fetched_at INTEGER NOT NULL
  );
  `,
];

/**
 * Settings that belong to one device, not the household. Backups leave them
 * out, and a restore keeps the device's own values. The API keys are here so
 * a backup file never carries them.
 */
export const DEVICE_ONLY_SETTINGS_SQL =
  "key IN ('tmdb_key', 'omdb_key', 'offline_seen', 'poster_offline_seen', 'poster_url', 'rec_mode', 'vault_notes_removed', 'checkin_done_month', 'old_poster_cache_removed', 'phone_person', 'sweep_done_month') OR key LIKE 'result\\_%' ESCAPE '\\'";
