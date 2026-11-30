<script lang="ts">
  import { loadContinue, type ContinueItem } from '../lib/continue';
  import { episodeLabel } from '../lib/episodes';
  import type { Mode } from '../lib/rec/types';
  import { nav } from '../lib/router.svelte';
  import { app } from '../lib/state.svelte';
  import Poster from './Poster.svelte';

  let { mode }: { mode: Mode } = $props();

  /** The row last read, and the mode it was read for, so another mode's row is never shown. */
  let row = $state<{ mode: Mode; items: ContinueItem[] } | null>(null);
  let latest = 0;

  // Read again when the mode changes or anything in the household's records does.
  $effect(() => {
    void app.version;
    const current = mode;
    const mine = ++latest;
    void loadContinue(current)
      .then((items) => {
        if (mine === latest) row = { mode: current, items };
      })
      // The row is a convenience: if it cannot be read, For you simply shows no row.
      .catch(() => undefined);
  });
</script>

{#if row && row.mode === mode && row.items.length > 0}
  <section class="continue" aria-labelledby="continue-heading">
    <h2 id="continue-heading">Continue</h2>
    <ul>
      {#each row.items as item (item.id)}
        <li>
          <a class="tile" {...nav({ name: 'title', id: item.id })}>
            <span class="thumb"><Poster path={item.posterPath} name={item.name} size="w185" /></span>
            <span class="name">{item.name}</span>
            {#if item.next}<span class="next">Next {episodeLabel(item.next.season, item.next.number)}</span>{/if}
            {#if item.aired > 0}<span class="progress">{item.watched} of {item.aired} watched</span>{/if}
          </a>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  .continue {
    margin: 0 0 1.25rem;
  }
  ul {
    display: flex;
    gap: 0.75rem;
    margin: 0;
    padding: 0 0 0.5rem;
    overflow-x: auto;
    list-style: none;
    scroll-snap-type: x proximity;
  }
  li {
    flex: 0 0 6.5rem;
    scroll-snap-align: start;
  }
  .tile {
    display: grid;
    align-content: start;
    gap: 0.2rem;
    color: inherit;
    text-decoration: none;
  }
  .thumb {
    margin-bottom: 0.2rem;
  }
  .name {
    display: -webkit-box;
    overflow: hidden;
    font-size: 0.9rem;
    font-weight: 600;
    line-height: 1.25;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .next {
    font-size: 0.85rem;
  }
  .progress {
    font-size: 0.8rem;
    color: var(--muted);
  }
</style>
