<script lang="ts">
  import { rateWatched, type Done } from '../lib/rec/reactions';
  import { spineOf } from '../lib/rec/shelves';
  import type { Mode } from '../lib/rec/types';
  import { app } from '../lib/state.svelte';
  import { loadToRate, type ToRateItem } from '../lib/torate';
  import RatingPicker from './RatingPicker.svelte';
  import Shelf from './Shelf.svelte';

  // For you's To rate shelf: titles watched lately with no rating that counts
  // for the mode (torate.ts), as spines. Tapping one opens a rating under the
  // shelf; saving it is quiet, as a reaction is, so today's picks stay put.
  let {
    mode,
    selected = $bindable(null),
    onopen,
    ondone,
  }: {
    mode: Mode;
    /** The title whose rating is open, if any. */
    selected?: string | null;
    /** A spine was opened: For you closes the open pick, so one thing is open at a time. */
    onopen: () => void;
    /** A rating was saved: For you shows it, with Undo. */
    ondone: (done: Done) => void;
  } = $props();

  /** The shelf last read, and the mode it was read for, so another mode's shelf is never shown. */
  let shelf = $state<{ mode: Mode; items: ToRateItem[] } | null>(null);
  let latest = 0;
  let value = $state<number | null>(null);
  let busy = $state(false);
  let failure = $state('');

  // Read again when the mode changes or anything in the household's records does.
  $effect(() => {
    void app.version;
    const current = mode;
    const mine = ++latest;
    void loadToRate(current)
      .then((items) => {
        if (mine === latest) shelf = { mode: current, items };
      })
      // The shelf is a convenience: if it cannot be read, For you simply shows none.
      .catch(() => undefined);
  });

  const items = $derived(shelf && shelf.mode === mode ? shelf.items : []);
  const open = $derived(items.find((item) => item.id === selected) ?? null);

  function toggle(id: string) {
    value = null;
    failure = '';
    if (selected === id) {
      selected = null;
    } else {
      selected = id;
      onopen();
    }
  }

  async function save(item: ToRateItem) {
    if (value == null || busy) return;
    busy = true;
    failure = '';
    try {
      const done = await rateWatched(mode, item.id, value);
      selected = null;
      value = null;
      ondone(done);
    } catch (error) {
      failure = `That didn't save: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      busy = false;
    }
  }
</script>

{#if items.length > 0}
  <Shelf id="rate" name="To rate" count={items.length} spines>
    {#each items as item (item.id)}
      {@const spine = spineOf(item.id)}
      <li>
        <button
          type="button"
          class="spine"
          style="--tone: {spine.tone}; --ink: {spine.ink}; width: {spine.width}px; height: {spine.height}px"
          aria-label={`${item.name}${item.year ? ` (${item.year})` : ''}, not rated yet`}
          aria-expanded={open?.id === item.id}
          aria-controls={open?.id === item.id ? 'open-rate' : undefined}
          onclick={() => toggle(item.id)}
        >
          <span class="title" aria-hidden="true">{item.name}</span>
          {#if item.year}<span class="year" aria-hidden="true">{item.year}</span>{/if}
        </button>
      </li>
    {/each}
    {#snippet after()}
      {#if open}
        <div class="rate" id="open-rate">
          <h3 class="name">{open.name}</h3>
          <p class="meta">Seen{open.year ? `, ${open.year}` : ''}. How was it?</p>
          <RatingPicker bind:value label={mode === 'US' ? 'Your agreed rating' : `${app.profiles[mode]}'s rating`} />
          {#if failure}<p class="warn small" role="alert">{failure}</p>{/if}
          <div class="actions">
            <button type="button" disabled={value == null || busy} onclick={() => save(open)}>Save</button>
            <button type="button" class="link" onclick={() => (selected = null)}>Not now</button>
          </div>
        </div>
      {:else}
        <p class="note small muted">Seen, not rated yet. A rating teaches your picks more than anything else.</p>
      {/if}
    {/snippet}
  </Shelf>
{/if}

<style>
  /* A spine, after the Library app's: the name up its length in the display face, the year at its foot. */
  .spine {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
    min-height: 0;
    padding: 0.5rem 0;
    border: 0;
    border-radius: 6px 6px 2px 2px;
    background: var(--tone);
    color: var(--ink);
    box-shadow:
      inset 1.5px 0 rgb(255 255 255 / 0.28),
      inset -2px 0 rgb(0 0 0 / 0.14);
    transition:
      transform 180ms cubic-bezier(0.2, 0.7, 0.2, 1),
      box-shadow 180ms ease-out;
  }
  .spine[aria-expanded='true'] {
    transform: translateY(-1.5rem);
    box-shadow: var(--shadow-lift);
  }
  .title {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    font: 400 0.9375rem/1.05 var(--display);
    white-space: nowrap;
    text-overflow: ellipsis;
    writing-mode: vertical-rl;
  }
  .year {
    font-size: 0.625rem;
    font-weight: 700;
    letter-spacing: 0.1em;
    line-height: 1;
    opacity: 0.85;
    writing-mode: vertical-rl;
  }
  .rate,
  .note {
    margin: 1rem 1rem 0;
  }
  .name {
    margin: 0;
    font: 400 1.75rem/1.1 var(--display);
    letter-spacing: -0.01em;
  }
  .meta {
    margin: 0.25rem 0 0.75rem;
    font-size: 0.85rem;
    color: var(--muted);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin-top: 0.75rem;
  }
  @media (prefers-reduced-motion: reduce) {
    .spine {
      transition: none;
    }
  }
</style>
