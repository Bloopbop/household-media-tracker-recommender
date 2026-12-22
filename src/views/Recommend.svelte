<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import CheckInCard from '../components/CheckInCard.svelte';
  import ContinueRow from '../components/ContinueRow.svelte';
  import Icon from '../components/Icon.svelte';
  import Poster from '../components/Poster.svelte';
  import RatingPicker from '../components/RatingPicker.svelte';
  import Shelf from '../components/Shelf.svelte';
  import ToRateShelf from '../components/ToRateShelf.svelte';
  import { refreshSlates, runRecJob } from '../lib/rec/job';
  import { logImpression, react, REACTION_LABEL, reactionsFor, type Done, type Reaction, type Target } from '../lib/rec/reactions';
  import { availabilityBadge, shelvesOf, type ShelfId } from '../lib/rec/shelves';
  import { getLastMode, loadSlate, setLastMode, type StoredPick, type StoredSlate } from '../lib/rec/store';
  import { modesFor, type Mode } from '../lib/rec/types';
  import { nav } from '../lib/router.svelte';
  import { app } from '../lib/state.svelte';
  import { KIND_LABEL, type ProfileId } from '../lib/types';

  let mode = $state<Mode | null>(null);
  /** This phone's person and Together, or all three on a phone both use. */
  const modes = $derived(modesFor(app.phonePerson));
  let slate = $state<StoredSlate | null>(null);
  let loaded = $state(false);
  /** The pick whose Seen it is asking for a rating. */
  let rating = $state<{ key: string; value: number | null } | null>(null);
  let busy = $state(false);
  let failure = $state('');
  /** The last reaction, while it can still be undone. */
  let done = $state<Done | null>(null);
  let doneTimer: ReturnType<typeof setTimeout> | undefined;

  /** The picks on their shelves, in the slate's order. */
  const shelves = $derived(slate ? shelvesOf(slate.picks) : []);
  /**
   * The pick open under its shelf, as last tapped: undefined until anything is,
   * which opens Tonight's first; null once the open one is closed.
   */
  let open = $state<{ shelf: ShelfId; key: string } | null | undefined>(undefined);
  /**
   * The open pick as the slate now holds it. A pick that has left its shelf (a
   * reaction, a rebuilt slate) gives way to Tonight's first on Tonight, and
   * closes on any other shelf.
   */
  const selected = $derived.by(() => {
    if (open === null) return null;
    const wanted = open ?? { shelf: 'tonight', key: '' };
    const shelf = shelves.find((candidate) => candidate.id === wanted.shelf);
    if (!shelf) return null;
    const found = shelf.picks.find((entry) => entry.pick.key === wanted.key) ?? (shelf.id === 'tonight' ? shelf.picks[0] : undefined);
    return found ? { shelf: shelf.id, ...found } : null;
  });

  /** The title open on To rate, if any. One thing is open at a time: a pick or a title to rate. */
  let rateOpen = $state<string | null>(null);

  /** Opens a pick under its shelf, or closes it when it is the one open. */
  function toggle(shelf: ShelfId, key: string) {
    rating = null;
    rateOpen = null;
    open = selected?.shelf === shelf && selected.pick.key === key ? null : { shelf, key };
  }

  /** Says what was saved, with Undo, for a few seconds. */
  function show(result: Done) {
    done = result;
    clearTimeout(doneTimer);
    doneTimer = setTimeout(() => (done = null), 8000);
  }

  onMount(() => {
    void getLastMode(modesFor(app.phonePerson)).then((last) => (mode = last));
    // Rebuild in the background if ratings or candidates changed since the last slate.
    void refreshSlates();
  });

  // A mode this phone no longer shows gives way to the first it does.
  $effect(() => {
    if (mode && !modes.includes(mode)) mode = modes[0];
  });

  $effect(() => {
    void app.slatesVersion;
    const current = mode;
    if (!current) return;
    void loadSlate(current).then((result) => {
      if (mode !== current) return;
      slate = result;
      loaded = true;
      if (result?.picks.length && app.slateShownMs == null) app.slateShownMs = Math.round(performance.now());
    });
  });

  async function choose(next: Mode) {
    if (next !== mode) {
      open = undefined;
      rating = null;
      rateOpen = null;
    }
    mode = next;
    await setLastMode(next);
  }

  const label = (value: Mode) => (value === 'US' ? 'Together' : app.profiles[value]);
  const listLabel = (people: ProfileId[]) =>
    mode !== 'US' ? 'On your list' : people.length === 2 ? 'On both lists' : `On ${app.profiles[people[0]]}'s list`;
  const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  async function respond(pick: StoredPick, position: number, reaction: Reaction) {
    if (!mode || busy) return;
    // Seen it asks for a rating first.
    if (reaction === 'seen' && rating?.key !== pick.key) {
      rating = { key: pick.key, value: null };
      return;
    }
    busy = true;
    failure = '';
    try {
      const result = await react({ mode, pick, position }, reaction, reaction === 'seen' ? (rating?.value ?? null) : null);
      rating = null;
      show(result);
    } catch (error) {
      failure = `That didn't save: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      busy = false;
    }
  }

  async function undo() {
    const last = done;
    done = null;
    clearTimeout(doneTimer);
    if (last) await last.undo();
  }

  // Impressions: a pick counts as shown once half of it is on screen.
  const targets = new Map<Element, Target>();
  let observer: IntersectionObserver | undefined;

  function shown(node: HTMLElement, target: Target) {
    observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const current = targets.get(entry.target);
          if (entry.isIntersecting && current) logImpression(current);
        }
      },
      { threshold: 0.5 },
    );
    targets.set(node, target);
    observer.observe(node);
    return {
      update(next: Target) {
        targets.set(node, next);
        // The list can change under a row that stays on screen (another mode, a rebuilt slate), and the observer
        // reports nothing for a row that has not moved. Observing it again makes it report where it stands, so the
        // pick it now shows is counted as shown.
        observer?.unobserve(node);
        observer?.observe(node);
      },
      destroy() {
        targets.delete(node);
        observer?.unobserve(node);
      },
    };
  }

  onDestroy(() => {
    observer?.disconnect();
    clearTimeout(doneTimer);
  });
</script>

<header class="head">
  <h1>For you</h1>
  <div class="modes" role="group" aria-label="Whose picks">
    {#each modes as value (value)}
      <button type="button" class="mode" aria-pressed={mode === value} onclick={() => choose(value)}>{label(value)}</button>
    {/each}
  </div>
</header>

<CheckInCard />

{#if mode}<ContinueRow {mode} />{/if}

{#if app.recStatus}<p class="status small muted" aria-live="polite">{app.recStatus}</p>{/if}
{#if app.recError && !app.recStatus}<p class="status small warn" role="status">{app.recError}</p>{/if}

{#if slate?.stats.coldProfile}
  <p class="notice">Learning your taste: rate more titles in the Library and these picks will sharpen.</p>
{/if}

{#snippet openPick(pick: StoredPick, position: number, current: Mode)}
  <div class="open-pick" id="open-pick">
    <div class="open-head">
      <h3 class="name">{pick.name}</h3>
      <a class="details" {...nav({ name: 'pick', key: pick.key, mode: current })}>Details <Icon name="arrow" size={18} /></a>
    </div>
    <p class="meta">{KIND_LABEL[pick.kind]}{pick.year ? ` · ${pick.year}` : ''} · {pick.evidence.availability.label}</p>
    <p class="reason">{pick.reason}</p>
    {#if pick.exploratory || pick.rewatch || pick.listedBy.length}
      <p class="tags">
        {#if pick.exploratory}<span class="tag">Exploratory</span>{/if}
        {#if pick.rewatch}<span class="tag">Rewatch</span>{/if}
        {#if pick.listedBy.length}<span class="tag">{listLabel(pick.listedBy)}</span>{/if}
      </p>
    {/if}
    {#if rating?.key === pick.key}
      <div class="seen">
        <RatingPicker bind:value={rating.value} label={current === 'US' ? 'Your agreed rating' : `${app.profiles[current]}'s rating`} />
        <div class="seen-actions">
          <button type="button" disabled={busy} onclick={() => respond(pick, position, 'seen')}>
            {rating.value == null ? 'Save without a rating' : 'Save'}
          </button>
          <button type="button" class="link" onclick={() => (rating = null)}>Cancel</button>
        </div>
      </div>
    {:else}
      <div class="reactions" role="group" aria-label={`Your reaction to ${pick.name}`}>
        {#each reactionsFor(pick, current) as reaction (reaction)}
          <button type="button" class="react" class:secondary={reaction !== 'watchlist'} disabled={busy} onclick={() => respond(pick, position, reaction)}>
            {REACTION_LABEL[reaction]}
          </button>
        {/each}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet toRate()}
  {#if mode}<ToRateShelf {mode} bind:selected={rateOpen} onopen={() => (open = null)} ondone={show} />{/if}
{/snippet}

{#if slate && slate.picks.length > 0 && mode}
  {@const current = mode}
  {#each shelves as shelf (shelf.id)}
    <Shelf id={shelf.id} name={shelf.name} count={shelf.picks.length} ordered>
      {#each shelf.picks as { pick, position } (pick.key)}
        {@const isOpen = selected?.pick.key === pick.key}
        {@const badge = availabilityBadge(pick.evidence.availability)}
        <li>
          <!-- The name is the card's label; the poster, the flag and the badge are shown, and the open pick says it all. -->
          <button
            type="button"
            class="title-card"
            style="--card-w: {shelf.id === 'tonight' ? 7 : 6}rem"
            aria-label={pick.name}
            aria-expanded={isOpen}
            aria-controls={isOpen ? 'open-pick' : undefined}
            use:shown={{ mode: current, pick, position }}
            onclick={() => toggle(shelf.id, pick.key)}
          >
            <Poster path={pick.posterPath} name={pick.name} />
            {#if pick.exploratory}<span class="flag" aria-hidden="true"></span>{/if}
            {#if badge}<span class="badge" aria-hidden="true">{badge}</span>{/if}
          </button>
        </li>
      {/each}
      {#snippet after()}
        {#if selected?.shelf === shelf.id}{@render openPick(selected.pick, selected.position, current)}{/if}
      {/snippet}
    </Shelf>
  {/each}
  {#if failure}<p class="warn small" role="alert">{failure}</p>{/if}
  {@render toRate()}
  <p class="small muted footer">
    Picked from {slate.stats.candidates.toLocaleString()} candidates · updated {when(slate.createdAt)}
  </p>
{:else if loaded}
  <div class="panel empty">
    {#if !app.tmdbKey}
      <p>Recommendations need a TMDB key. <a {...nav({ name: 'settings' })}>Add one in Settings</a>.</p>
    {:else if app.recStatus}
      <p>Your first picks appear here as the candidates come in. Keep the app open; this takes about ten minutes the first time.</p>
    {:else if !app.online}
      <p>Recommendations need one session with a network connection to find candidates.</p>
    {:else}
      <p>No picks yet.</p>
      <button type="button" onclick={() => runRecJob()}>Look for picks now</button>
    {/if}
  </div>
  {@render toRate()}
{/if}

{#if done}
  <div class="done" role="status">
    <span>{done.message}</span>
    <button type="button" class="link" onclick={undo}>Undo</button>
  </div>
{/if}

<style>
  /* The heading, with whose picks beside it; on a narrow screen with three to choose from, they go below. */
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem 1rem;
    margin-bottom: 1rem;
  }
  .head h1 {
    font: 400 2.5rem/1 var(--display);
    letter-spacing: -0.01em;
  }
  .modes {
    display: flex;
    padding: 3px;
    border-radius: 999px;
    background: var(--panel);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .mode {
    padding: 0 1rem;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--text);
  }
  .mode[aria-pressed='true'] {
    background: var(--accent);
    color: var(--on-accent);
  }
  .status {
    margin: 1rem 0 0;
  }
  .notice {
    margin: 1rem 0;
  }
  /* The open pick, under its shelf; the shelf runs to the screen's edges, the pick keeps the page's margins. */
  .open-pick {
    margin: 1rem 1rem 0;
  }
  .open-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.75rem;
  }
  .open-pick .name {
    margin: 0;
    font: 400 1.75rem/1.1 var(--display);
    letter-spacing: -0.01em;
  }
  .details {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 0.25rem;
    min-height: 2.75rem;
    color: var(--accent);
    font-weight: 600;
    text-decoration: none;
  }
  .meta {
    margin: 0.25rem 0 0;
    font-size: 0.85rem;
    color: var(--muted);
  }
  .reason {
    margin: 0.6rem 0 0;
    line-height: 1.4;
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    margin: 0.6rem 0 0;
  }
  .tag {
    padding: 0.1rem 0.5rem;
    border: 1px solid var(--line);
    border-radius: 999px;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--muted);
  }
  /* Two to a row; with an odd number, the first takes the whole row. */
  .reactions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.5rem;
    margin-top: 0.9rem;
  }
  .reactions > :first-child:nth-last-child(odd) {
    grid-column: 1 / -1;
  }
  .react {
    padding: 0.5rem 0.5rem;
    line-height: 1.15;
  }
  .seen {
    display: grid;
    gap: 0.5rem;
    margin-top: 0.9rem;
    padding: 0.75rem;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--panel);
  }
  .seen-actions {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .footer {
    margin-top: 1.75rem;
  }
  .done {
    position: fixed;
    inset: auto max(1rem, env(safe-area-inset-right)) calc(var(--tabbar-h) + 0.75rem + env(safe-area-inset-bottom))
      max(1rem, env(safe-area-inset-left));
    z-index: 11;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    max-width: 46rem;
    margin: 0 auto;
    padding: 0.25rem 0.5rem 0.25rem 1rem;
    border-radius: var(--radius);
    background: var(--accent);
    color: var(--on-accent);
    font-size: 0.9rem;
    box-shadow: 0 4px 16px rgb(0 0 0 / 0.2);
  }
  @media (prefers-reduced-motion: no-preference) {
    .done {
      animation: rise 180ms ease-out;
    }
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(0.5rem);
    }
  }
  .done .link {
    color: var(--on-accent);
    font-weight: 700;
  }
  /* The usual ring is the accent colour, which is this toast's background. */
  .done .link:focus-visible {
    outline-color: var(--on-accent);
  }
  .empty {
    display: grid;
    gap: 0.75rem;
    padding: 1rem;
  }
  .empty p {
    margin: 0;
  }
</style>
