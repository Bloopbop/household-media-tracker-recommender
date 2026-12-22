<script lang="ts">
  import type { Snippet } from 'svelte';

  // A shelf on For you: its name and count, a sideways row of title cards, and the
  // tinted acrylic ledge in front of their lower edge, after the Library app's
  // shelves. The row's items are the caller's <li> elements; `after` is what sits
  // under the shelf, such as the open pick.
  let {
    id,
    name,
    count = null,
    ordered = false,
    spines = false,
    children,
    after,
  }: {
    /** Names the shelf's ledge colour (--ledge-<id>) and its class, shelf-<id>. */
    id: string;
    name: string;
    count?: number | null;
    /** A ranked row (the picks) is an ordered list. */
    ordered?: boolean;
    /** Narrow spines stand closer together than cards. */
    spines?: boolean;
    children: Snippet;
    after?: Snippet;
  } = $props();
</script>

<section class="shelf shelf-{id}" style="--ledge: var(--ledge-{id})" aria-labelledby="{id}-shelf">
  <h2 id="{id}-shelf" class="name">
    {name}{#if count != null}<span class="count"><span class="visually-hidden">, </span>{count}</span>{/if}
  </h2>
  <div class="body">
    <svelte:element this={ordered ? 'ol' : 'ul'} class="row" class:spines>{@render children()}</svelte:element>
    <div class="ledge" aria-hidden="true"></div>
  </div>
  {@render after?.()}
</section>

<style>
  /* Full width: the row and its ledge run to the screen's edges. */
  .shelf {
    margin: 1.75rem -1rem 0;
  }
  .name {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    margin: 0 1rem;
    font: 400 1.875rem/2rem var(--display);
    letter-spacing: -0.01em;
    text-transform: none;
    color: var(--text);
  }
  .count {
    font: 500 0.8125rem/1.2 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    color: var(--muted);
  }
  .body {
    position: relative;
    padding-bottom: 0.75rem;
  }
  /* Room above the cards for the open one to rise into. */
  .row {
    display: flex;
    align-items: flex-end;
    gap: 0.875rem;
    margin: 0;
    padding: 1.875rem 1rem 0;
    list-style: none;
    overflow-x: auto;
    scroll-snap-type: x proximity;
    scroll-padding: 0 1rem;
    scrollbar-width: none;
  }
  .row::-webkit-scrollbar {
    display: none;
  }
  .row > :global(li) {
    flex: none;
    scroll-snap-align: start;
  }
  /* Spines stand on the ledge: it covers only their lowest 8px. */
  .row.spines {
    gap: 3px;
    padding-bottom: 1.25rem;
  }
  .ledge {
    position: absolute;
    right: 10px;
    bottom: 0;
    left: 10px;
    z-index: 2;
    height: 2.5rem;
    border-radius: 0.375rem;
    pointer-events: none;
    -webkit-backdrop-filter: blur(2px) saturate(1.4);
    backdrop-filter: blur(2px) saturate(1.4);
    box-shadow:
      inset 0 1px 0 rgb(255 255 255 / 0.6),
      inset 0 -1px 0 rgb(0 0 0 / 0.14),
      0 16px 18px -12px var(--ledge);
  }
  .ledge::before {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--ledge);
    opacity: 0.62;
  }
  /* Two screws, as on the Library app's acrylic shelves. */
  .ledge::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background:
      radial-gradient(circle at 14px 50%, rgb(255 255 255 / 0.85) 0 2px, rgb(0 0 0 / 0.22) 2.5px 3.5px, transparent 4px),
      radial-gradient(circle at calc(100% - 14px) 50%, rgb(255 255 255 / 0.85) 0 2px, rgb(0 0 0 / 0.22) 2.5px 3.5px, transparent 4px);
  }
</style>
