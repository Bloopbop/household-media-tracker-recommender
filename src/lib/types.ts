export type Kind = 'movie' | 'series';
export type ProfileId = 'A' | 'B';
/** 'US' is the household's agreed rating. */
export type Rater = ProfileId | 'US';
export type Status = 'watchlist' | 'watching' | 'watched' | 'dropped' | 'not_interested';
/** Who took part: one person, or both together. */
export type Who = ProfileId | 'both';

export const PROFILE_IDS: ProfileId[] = ['A', 'B'];
export const RATERS: Rater[] = ['US', 'A', 'B'];
export const STATUSES: Status[] = ['watchlist', 'watching', 'watched', 'dropped', 'not_interested'];

export const STATUS_LABEL: Record<Status, string> = {
  watchlist: 'Want to watch',
  watching: 'Watching',
  watched: 'Watched',
  dropped: 'Dropped',
  not_interested: 'Not interested',
};

export const KIND_LABEL: Record<Kind, string> = { movie: 'Movie', series: 'Series' };

export interface Profiles {
  A: string;
  B: string;
}

/** One title as the library grid needs it. */
export interface LibraryItem {
  id: string;
  kind: Kind;
  name: string;
  year: number | null;
  tmdbId: number | null;
  source: string;
  createdAt: number;
  posterPath: string | null;
  genres: string[];
  ratings: Partial<Record<Rater, number>>;
  status: Partial<Record<ProfileId, Status>>;
  wouldRewatch: Partial<Record<ProfileId, boolean>>;
  watchedTogether: boolean;
  notes: string;
}

export interface WatchEvent {
  id: string;
  participants: 1 | 2 | 3;
  watchedOn: string | null;
  completion: number;
  isRewatch: boolean;
  source: string;
  createdAt: number;
}

export interface Note {
  id: string;
  author: Rater;
  text: string;
  updatedAt: number;
}

export interface Provider {
  id: number;
  name: string;
  logoPath: string | null;
}

export interface Availability {
  region: string;
  stream: Provider[];
  free: Provider[];
  ads: Provider[];
  rent: Provider[];
  buy: Provider[];
}

export interface TitleRef {
  kind: Kind;
  tmdbId: number;
}

/**
 * Version of the TmdbTitle shape. Rows saved under an older shape are treated
 * as stale and fetched again. 2 added the ids the recommender needs.
 */
export const TMDB_SHAPE_VERSION = 2;

/**
 * The subset of a TMDB record the app keeps. TMDB data may be cached for at
 * most six months, so this lives only in cache.db.
 */
export interface TmdbTitle {
  /** Absent on rows saved before version 2. */
  version?: number;
  kind: Kind;
  tmdbId: number;
  name: string;
  originalName: string;
  year: number | null;
  endYear: number | null;
  firstAirDate: string | null;
  overview: string;
  posterPath: string | null;
  runtime: number | null;
  genres: string[];
  voteAverage: number | null;
  voteCount: number;
  originalLanguage: string;
  countries: string[];
  directors: string[];
  writers: string[];
  cast: { name: string; character: string }[];
  keywords: string[];
  imdbId: string | null;
  status: string;
  seasons: number | null;
  episodes: number | null;
  recommendations: TitleRef[];
  similar: TitleRef[];
  availability: Availability | null;
  // Version 2: ids aligned with the name lists above, for the recommender.
  genreIds?: number[];
  keywordIds?: number[];
  directorIds?: number[];
  writerIds?: number[];
  castIds?: number[];
  /** Movies: the franchise (TMDB collection) it belongs to. */
  collectionId?: number | null;
  popularity?: number;
}

export interface OmdbScores {
  imdbRating: number | null;
  imdbVotes: number | null;
  rottenTomatoes: number | null;
  metacritic: number | null;
}

export interface TvmazeEpisode {
  season: number;
  number: number;
  name: string;
  /** YYYY-MM-DD, as TVmaze dates it, or null when no date is announced. */
  airdate: string | null;
  runtime: number | null;
}

/**
 * A show and its regular episodes, trimmed to what the app uses. TVmaze data is
 * CC BY-SA 4.0 with no caching limit; it lives in cache.db, and the season,
 * number and air date of each episode are copied to household.db.
 */
export interface TvmazeShow {
  id: number;
  name: string;
  /** 'Running', 'Ended', 'To Be Determined' or 'In Development'. */
  status: string;
  premiered: string | null;
  /** TVmaze's own time of the show's last change, in seconds. */
  updated: number;
  /** The show's page on tvmaze.com, for the credit. */
  url: string;
  /** In order of season, then number. */
  episodes: TvmazeEpisode[];
}

/**
 * One episode on the title page: the household's record of it, with its name
 * from the cached TVmaze record when there is one.
 */
export interface EpisodeItem {
  /** The episode's code within the series: 's1e3'. */
  id: string;
  season: number;
  number: number;
  name: string;
  airdate: string | null;
  /** Who took part in each check-off, without repeats: 1 first person, 2 second person, 3 both together. */
  checks: number[];
}

export interface SearchResult {
  kind: Kind;
  tmdbId: number;
  name: string;
  originalName: string;
  year: number | null;
  posterPath: string | null;
  popularity: number;
  /** Series only: where it was made, as ISO country codes. */
  originCountry: string[];
}

/** Everything the title page shows about one title. */
export interface TitleDetail {
  id: string;
  kind: Kind;
  name: string;
  year: number | null;
  tmdbId: number | null;
  tmdbCheckedAt: number | null;
  imdbId: string | null;
  source: string;
  createdAt: number;
  ratings: Partial<Record<Rater, number>>;
  status: Partial<Record<ProfileId, Status>>;
  wouldRewatch: Partial<Record<ProfileId, boolean>>;
  events: WatchEvent[];
  notes: Note[];
  tmdb: TmdbTitle | null;
  tmdbFetchedAt: number | null;
  omdb: OmdbScores | null;
  omdbFetchedAt: number | null;
  /** The cached TVmaze record without its episode list (that is in episodes), for a series. */
  tvmaze: Omit<TvmazeShow, 'episodes'> | null;
  tvmazeFetchedAt: number | null;
  /** The series' episodes with who has checked them off; empty for a movie or before TVmaze has answered. */
  episodes: EpisodeItem[];
}
