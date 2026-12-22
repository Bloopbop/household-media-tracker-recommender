<script lang="ts">
  import { continueLabel, loadContinue, type ContinueItem } from '../lib/continue';
  import { episodeLabel } from '../lib/episodes';
  import type { Mode } from '../lib/rec/types';
  import { nav } from '../lib/router.svelte';
  import { app } from '../lib/state.svelte';
  import Poster from './Poster.svelte';
  import Shelf from './Shelf.svelte';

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
  <Shelf id="continue" name="Continue" count={row.items.length}>
    {#each row.items as item (item.id)}
      <li>
        <!-- The label says it all; the card shows the poster, the next episode and a bar of how far along. -->
        <a class="title-card" style="--card-w: 5.5rem" aria-label={continueLabel(item)} {...nav({ name: 'title', id: item.id })}>
          <Poster path={item.posterPath} name={item.name} />
          {#if item.aired > 0}<span class="strip" aria-hidden="true"><i style="width: {Math.round((item.watched / item.aired) * 100)}%"></i></span>{/if}
          {#if item.next}<span class="badge" aria-hidden="true">{episodeLabel(item.next.season, item.next.number)}</span>{/if}
        </a>
      </li>
    {/each}
  </Shelf>
{/if}
