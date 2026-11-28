// Episodes: what checking one off means, and the lists the title page and the
// Continue row are made from. The functions are pure and unit tested; the
// statements run on SQLite in repo.ts, and in the tests on SQLite in memory.
//
// A check-off is a watch_event with an episode_id, and its participants say who
// took part: 1 the first person, 2 the second, 3 both, together. Those events
// belong to the episode. Everything that reasons about a title as a whole
// (its history, a rewatch, the recommender) leaves them out.

import type { Statement } from './db';
import { participantsFor, profilesIn } from './ratings';
import type { EpisodeItem, Profiles, TvmazeShow, Who } from './types';

/** An episode's code within its series, the id it has in household.db: 's1e3'. */
export const episodeCode = (season: number, number: number): string => `s${season}e${number}`;

export const episodeLabel = (season: number, number: number): string => `S${season} E${number}`;

/** An episode has aired once its air date is today or earlier. Dates are YYYY-MM-DD, so they compare as text. */
export const hasAired = (airdate: string | null, today: string): boolean => airdate != null && airdate <= today;

/**
 * Whether an episode counts as watched for the two together, or for one
 * person. A person watched it if they were in any check-off, alone or with the
 * other; the two together watched it only if a check-off was theirs together.
 */
export function watchedBy(checks: readonly number[], who: Who): boolean {
  if (who === 'both') return checks.includes(3);
  const bit = participantsFor(who);
  return checks.some((participants) => (participants & bit) !== 0);
}

/** Who watched an episode, in words for the list; empty when nobody has. */
export function watchedLabel(checks: readonly number[], names: Profiles): string {
  if (checks.length === 0) return '';
  if (checks.includes(3)) return 'Together';
  const first = checks.some((participants) => (participants & 1) !== 0);
  const second = checks.some((participants) => (participants & 2) !== 0);
  if (first && second) return `${names.A} and ${names.B}, separately`;
  return first ? names.A : names.B;
}

/**
 * What to watch next: the first aired episode after the latest one checked
 * off, or the first aired episode when none is. Episodes skipped on the way
 * stay skipped, so a series can be picked up midway by checking off the
 * episode reached. Undefined when there is nothing aired and unwatched beyond.
 * The episodes are in order, season by season.
 */
export function nextUnwatched(episodes: readonly EpisodeItem[], who: Who, today: string): EpisodeItem | undefined {
  let latest = -1;
  episodes.forEach((episode, index) => {
    if (watchedBy(episode.checks, who)) latest = index;
  });
  return episodes.slice(latest + 1).find((episode) => hasAired(episode.airdate, today));
}

export interface Progress {
  /** Aired episodes checked off. */
  watched: number;
  aired: number;
  total: number;
}

export function progress(episodes: readonly EpisodeItem[], who: Who, today: string): Progress {
  let watched = 0;
  let aired = 0;
  for (const episode of episodes) {
    if (!hasAired(episode.airdate, today)) continue;
    aired++;
    if (watchedBy(episode.checks, who)) watched++;
  }
  return { watched, aired, total: episodes.length };
}

export interface SeasonGroup {
  season: number;
  episodes: EpisodeItem[];
}

export function groupBySeason(episodes: readonly EpisodeItem[]): SeasonGroup[] {
  const groups: SeasonGroup[] = [];
  for (const episode of episodes) {
    const last = groups[groups.length - 1];
    if (last && last.season === episode.season) last.episodes.push(episode);
    else groups.push({ season: episode.season, episodes: [episode] });
  }
  return groups;
}

// ---------------------------------------------------------------- writing

/**
 * The statements that save a show: its whole record in cache.db, the TVmaze id
 * on the title, and each episode's season, number and air date in household.db
 * (a new air date replaces the old). An episode TVmaze no longer lists is
 * dropped from household.db unless something was checked off against it.
 */
export function showStatements(titleId: string, show: TvmazeShow, at: number): Statement[] {
  const episodes = JSON.stringify(show.episodes);
  const code = "'s' || json_extract(value, '$.season') || 'e' || json_extract(value, '$.number')";
  return [
    {
      sql: `INSERT INTO cache.tvmaze_show (id, data, updated, fetched_at) VALUES (?, ?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET data = excluded.data, updated = excluded.updated, fetched_at = excluded.fetched_at`,
      bind: [show.id, JSON.stringify(show), show.updated, at],
    },
    // Not a change a person made, so the title's own updated_at stays: combining
    // phones takes the later of two edits by it.
    { sql: 'UPDATE title SET tvmaze_id = ? WHERE id = ? AND (tvmaze_id IS NULL OR tvmaze_id <> ?)', bind: [show.id, titleId, show.id] },
    {
      sql: `INSERT INTO episode (title_id, id, season, number, airdate)
            SELECT ?, ${code}, json_extract(value, '$.season'), json_extract(value, '$.number'), json_extract(value, '$.airdate')
              FROM json_each(?) WHERE true
            ON CONFLICT (title_id, id) DO UPDATE SET airdate = excluded.airdate`,
      bind: [titleId, episodes],
    },
    {
      sql: `DELETE FROM episode
             WHERE title_id = ? AND id NOT IN (SELECT ${code} FROM json_each(?))
               AND id NOT IN (SELECT episode_id FROM watch_event WHERE title_id = ? AND episode_id IS NOT NULL)`,
      bind: [titleId, episodes, titleId],
    },
  ];
}

const EVENT_COLUMNS = 'id, title_id, episode_id, participants, watched_on, completion, is_rewatch, source, created_at';

export interface CheckInput {
  titleId: string;
  episodeIds: readonly string[];
  who: Who;
  /** YYYY-MM-DD, or null when the date is not known, as when catching up on a whole season. */
  watchedOn: string | null;
}

/**
 * Checks episodes off. One already checked off for the same people is left
 * alone, and each person in it who has no status, or only Want to watch,
 * Dropped or Not interested, becomes Watching.
 */
export function checkStatements(input: CheckInput, at: number, newId: () => string = () => crypto.randomUUID()): Statement[] {
  if (input.episodeIds.length === 0) return [];
  const participants = participantsFor(input.who);
  const inserts = input.episodeIds.map((episodeId): Statement => {
    if (participants === 3) {
      return {
        sql: `INSERT INTO watch_event (${EVENT_COLUMNS})
              SELECT ?, ?, ?, 3, ?, 1, 0, 'episode', ?
               WHERE NOT EXISTS (SELECT 1 FROM watch_event WHERE title_id = ? AND episode_id = ? AND participants = 3)`,
        bind: [newId(), input.titleId, episodeId, input.watchedOn, at, input.titleId, episodeId],
      };
    }
    return {
      sql: `INSERT INTO watch_event (${EVENT_COLUMNS})
            SELECT ?, ?, ?, ?, ?, 1, 0, 'episode', ?
             WHERE NOT EXISTS (SELECT 1 FROM watch_event WHERE title_id = ? AND episode_id = ? AND (participants & ?) != 0)`,
      bind: [newId(), input.titleId, episodeId, participants, input.watchedOn, at, input.titleId, episodeId, participants],
    };
  });
  const watching = profilesIn(participants).map(
    (person): Statement => ({
      sql: `INSERT INTO title_state (profile_id, title_id, status, updated_at) VALUES (?, ?, 'watching', ?)
            ON CONFLICT (profile_id, title_id) DO UPDATE SET status = 'watching', updated_at = excluded.updated_at
             WHERE title_state.status IS NULL OR title_state.status NOT IN ('watching', 'watched')`,
      bind: [person, input.titleId, at],
    }),
  );
  return [...inserts, ...watching];
}

export interface UncheckInput {
  titleId: string;
  episodeIds: readonly string[];
  who: Who;
}

/**
 * Takes episodes off. Unchecking for both removes the check-offs the two made
 * together. Unchecking for one person removes theirs, and a check-off the two
 * made together becomes the other person's alone, since they did watch it.
 */
export function uncheckStatements(input: UncheckInput, at: number, newId: () => string = () => crypto.randomUUID()): Statement[] {
  const participants = participantsFor(input.who);
  const other = participants === 1 ? 2 : 1;
  return input.episodeIds.flatMap((episodeId): Statement[] => {
    if (participants === 3) {
      return [{ sql: 'DELETE FROM watch_event WHERE title_id = ? AND episode_id = ? AND participants = 3', bind: [input.titleId, episodeId] }];
    }
    return [
      {
        sql: `INSERT INTO watch_event (${EVENT_COLUMNS})
              SELECT ?, title_id, episode_id, ?, watched_on, 1, 0, source, ?
                FROM watch_event
               WHERE title_id = ? AND episode_id = ? AND participants = 3
                 AND NOT EXISTS (SELECT 1 FROM watch_event x WHERE x.title_id = ? AND x.episode_id = ? AND x.participants = ?)
               LIMIT 1`,
        bind: [newId(), other, at, input.titleId, episodeId, input.titleId, episodeId, other],
      },
      {
        sql: 'DELETE FROM watch_event WHERE title_id = ? AND episode_id = ? AND (participants & ?) != 0',
        bind: [input.titleId, episodeId, participants],
      },
    ];
  });
}
