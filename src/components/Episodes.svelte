<script lang="ts" module>
  import type { Who } from '../lib/types';

  /** Who is being checked off for, kept while the app is open so it carries from one series to the next. */
  let lastWho: Who = 'both';
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import { episodeLabel, groupBySeason, hasAired, nextUnwatched, progress, watchedBy, watchedLabel, type SeasonGroup } from '../lib/episodes';
  import { refreshEpisodes } from '../lib/gateway/episodes';
  import { localToday } from '../lib/library';
  import { checkEpisodes, uncheckEpisodes } from '../lib/repo';
  import { app, changed } from '../lib/state.svelte';
  import { PROFILE_IDS, type EpisodeItem, type TitleDetail } from '../lib/types';

  let { detail, onmarkwatched }: { detail: TitleDetail; onmarkwatched?: () => void } = $props();

  let who = $state<Who>(lastWho);
  let busy = $state(false);
  let fetching = $state(false);
  let failure = $state('');
  let armed = $state('');

  const today = localToday();
  const episodes = $derived(detail.episodes);
  const groups = $derived(groupBySeason(episodes));
  const next = $derived(nextUnwatched(episodes, who, today));
  const stats = $derived(progress(episodes, who, today));
  const upcoming = $derived(episodes.find((episode) => episode.airdate != null && !hasAired(episode.airdate, today)));
  const openSeason = $derived(next?.season ?? groups[groups.length - 1]?.season);
  const people = $derived(who === 'both' ? PROFILE_IDS : [who]);
  const finished = $derived(
    detail.tvmaze?.status === 'Ended' &&
      stats.total > 0 &&
      stats.watched === stats.total &&
      !people.every((person) => detail.status[person] === 'watched'),
  );

  const choices = $derived<{ value: Who; label: string }[]>([
    { value: 'both', label: 'Both' },
    { value: 'A', label: app.profiles.A },
    { value: 'B', label: app.profiles.B },
  ]);

  function choose(value: Who) {
    who = value;
    lastWho = value;
    armed = '';
  }

  const dateText = (airdate: string) =>
    new Date(`${airdate}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const fetchedOn = (at: number | null) =>
    at ? new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';

  /** The list is fetched from TVmaze when it is missing or due; the title page reloads when it arrives. */
  async function load(force: boolean) {
    if (!app.online) return;
    fetching = true;
    failure = '';
    try {
      await refreshEpisodes(detail.id, { force });
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      fetching = false;
    }
  }

  // A series just added has no IMDb id until TMDB answers, and a phone that was
  // offline has nothing to ask with: the list is fetched when either changes.
  const ready = $derived(app.online && (detail.imdbId != null || detail.tvmaze != null));
  $effect(() => {
    if (ready) {
      untrack(() => {
        void load(false);
      });
    }
  });

  async function write(action: () => Promise<void>, revert?: () => void) {
    busy = true;
    failure = '';
    armed = '';
    try {
      await action();
      changed();
    } catch (error) {
      failure = `That didn’t save: ${error instanceof Error ? error.message : String(error)}`;
      revert?.();
    } finally {
      busy = false;
    }
  }

  function toggle(episode: EpisodeItem, checked: boolean, input: HTMLInputElement) {
    return write(
      () =>
        checked
          ? checkEpisodes({ titleId: detail.id, episodeIds: [episode.id], who, watchedOn: today })
          : uncheckEpisodes({ titleId: detail.id, episodeIds: [episode.id], who }),
      () => (input.checked = !checked),
    );
  }

  /** Catching up on a season: the date is not known, so none is recorded. */
  function checkSeason(group: SeasonGroup) {
    const ids = group.episodes.filter((episode) => hasAired(episode.airdate, today) && !watchedBy(episode.checks, who)).map((episode) => episode.id);
    return write(() => checkEpisodes({ titleId: detail.id, episodeIds: ids, who, watchedOn: null }));
  }

  /** Two taps: the first arms it, the second does it. */
  function uncheckSeason(group: SeasonGroup) {
    const key = `season-${group.season}`;
    if (armed !== key) {
      armed = key;
      setTimeout(() => {
        if (armed === key) armed = '';
      }, 4000);
      return;
    }
    const ids = group.episodes.filter((episode) => watchedBy(episode.checks, who)).map((episode) => episode.id);
    return write(() => uncheckEpisodes({ titleId: detail.id, episodeIds: ids, who }));
  }

  const emptyText = $derived.by(() => {
    if (fetching) return 'Loading the episode list…';
    if (failure) return '';
    if (detail.imdbId == null) return 'This series has no IMDb id yet, so its episodes cannot be looked up. Update its details first.';
    if (!app.online) return 'The episode list has not been downloaded yet. It loads when you are online.';
    return 'TVmaze has no episode list for this series.';
  });
</script>

<section aria-labelledby="episodes">
  <h2 id="episodes">Episodes</h2>

  {#if episodes.length === 0}
    {#if emptyText}<p class="small muted" aria-live="polite">{emptyText}</p>{/if}
  {:else}
    <div class="who">
      <span class="muted small" id="episodes-who">Checking off for</span>
      <div class="chips" role="group" aria-labelledby="episodes-who">
        {#each choices as choice (choice.value)}
          <button type="button" class="chip" aria-pressed={who === choice.value} onclick={() => choose(choice.value)}>{choice.label}</button>
        {/each}
      </div>
    </div>

    <div class="panel summary" aria-live="polite">
      {#if next}
        <p class="next">
          <span class="muted small">Next</span>
          <strong>{episodeLabel(next.season, next.number)}</strong>{next.name ? ` · ${next.name}` : ''}
        </p>
      {:else if finished}
        <p class="next"><strong>Every episode is checked off.</strong></p>
      {:else if upcoming?.airdate}
        <p class="next"><strong>Caught up.</strong> The next episode airs {dateText(upcoming.airdate)}.</p>
      {:else if stats.aired > 0}
        <p class="next"><strong>Caught up.</strong> No new episodes are announced.</p>
      {:else}
        <p class="next">None of the episodes has aired yet.</p>
      {/if}
      <p class="small muted">{stats.watched} of {stats.aired} aired episode{stats.aired === 1 ? '' : 's'} watched</p>
      {#if finished && onmarkwatched}
        <button type="button" class="secondary" onclick={onmarkwatched}>Mark it watched and rate it</button>
      {/if}
    </div>

    {#each groups as group (group.season)}
      {@const season = progress(group.episodes, who, today)}
      <details class="season" open={group.season === openSeason}>
        <summary>
          <span class="season-name">Season {group.season}</span>
          <span class="muted small">
            {season.watched} of {season.aired} watched{season.total > season.aired ? ` · ${season.total - season.aired} to air` : ''}
          </span>
        </summary>
        <div class="season-actions">
          {#if season.aired > season.watched}
            <button type="button" class="secondary" disabled={busy} onclick={() => checkSeason(group)}>Check off aired episodes</button>
          {/if}
          {#if season.watched > 0}
            <button type="button" class="link" disabled={busy} onclick={() => uncheckSeason(group)}>
              {armed === `season-${group.season}` ? 'Tap again to uncheck the season' : 'Uncheck season'}
            </button>
          {/if}
        </div>
        <ul class="episodes">
          {#each group.episodes as episode (episode.id)}
            {@const aired = hasAired(episode.airdate, today)}
            {@const by = watchedLabel(episode.checks, app.profiles)}
            <li>
              <label class="episode" class:unaired={!aired}>
                <input
                  type="checkbox"
                  checked={watchedBy(episode.checks, who)}
                  disabled={busy || !aired}
                  onchange={(event) => toggle(episode, event.currentTarget.checked, event.currentTarget)}
                />
                <span class="number">{episode.number}</span>
                <span class="text">
                  <span class="name">{episode.name || `Episode ${episode.number}`}</span>
                  <span class="meta small muted">
                    {aired ? dateText(episode.airdate as string) : episode.airdate ? `Airs ${dateText(episode.airdate)}` : 'No air date yet'}{by ? ` · ${by}` : ''}
                  </span>
                </span>
              </label>
            </li>
          {/each}
        </ul>
      </details>
    {/each}
  {/if}

  {#if failure}<p class="small warn" role="status">{failure}</p>{/if}
  {#if fetching && episodes.length > 0}<p class="small muted" aria-live="polite">Updating the episode list…</p>{/if}

  <p class="credit">
    Episode data from <a href={detail.tvmaze?.url ?? 'https://www.tvmaze.com'} rel="noreferrer">TVmaze</a>, licensed CC BY-SA 4.0{detail.tvmazeFetchedAt
      ? `, as of ${fetchedOn(detail.tvmazeFetchedAt)}`
      : ''}.
    {#if app.online}
      <button type="button" class="link" disabled={fetching} onclick={() => load(true)}>Update episodes</button>
    {/if}
  </p>
</section>

<style>
  section {
    margin-top: 1.5rem;
  }
  .who {
    display: grid;
    gap: 0.4rem;
    margin-bottom: 0.75rem;
  }
  /* A button takes the accent colour's text by default; a chip not pressed has the panel's colour behind it. */
  .chip:not([aria-pressed='true']) {
    color: var(--text);
  }
  .summary {
    display: grid;
    gap: 0.3rem;
    justify-items: start;
    padding: 0.8rem 0.9rem;
    margin-bottom: 0.75rem;
  }
  .summary p {
    margin: 0;
  }
  .summary .next {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.25rem 0.5rem;
  }
  .summary button {
    margin-top: 0.4rem;
  }
  .season {
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    background: var(--panel);
    margin-bottom: 0.5rem;
  }
  summary {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.25rem 0.75rem;
    min-height: 2.75rem;
    padding: 0.6rem 0.9rem;
    cursor: pointer;
  }
  .season-name {
    font-weight: 600;
  }
  .season-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.75rem;
    padding: 0 0.9rem 0.5rem;
  }
  .episodes {
    margin: 0;
    padding: 0;
    list-style: none;
    border-top: 1px solid var(--line);
  }
  .episodes li + li {
    border-top: 1px solid var(--line);
  }
  .episode {
    display: grid;
    grid-template-columns: auto 1.75rem 1fr;
    align-items: center;
    gap: 0.6rem;
    min-height: 2.75rem;
    padding: 0.45rem 0.9rem;
    cursor: pointer;
  }
  .episode input {
    width: 1.35rem;
    height: 1.35rem;
    min-height: 1.35rem;
    margin: 0;
  }
  /* Not aired yet: the box is disabled and the name muted, while the air date stays readable. */
  .episode.unaired {
    cursor: default;
  }
  .episode.unaired .name {
    color: var(--muted);
  }
  .number {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  .text {
    display: grid;
    min-width: 0;
  }
  .name {
    overflow-wrap: anywhere;
  }
</style>
