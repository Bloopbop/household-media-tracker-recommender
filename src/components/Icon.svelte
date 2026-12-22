<script lang="ts" module>
  export type IconName = 'play' | 'grid' | 'sliders' | 'plus' | 'arrow';
</script>

<script lang="ts">
  /** Line icons on a 24-unit grid, drawn for this app: 2-unit rounded strokes in the text colour. */
  let { name, size = 22 }: { name: IconName; size?: number } = $props();
</script>

<!-- Always beside a visible label, so it is hidden from screen readers. -->
<svg
  class="icon"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="2"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  focusable="false"
>
  {#if name === 'play'}
    <!-- For you: what to watch next. -->
    <circle cx="12" cy="12" r="9" />
    <path d="M10 8.6v6.8l5.4-3.4z" />
  {:else if name === 'grid'}
    <!-- Library: the poster grid. -->
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
  {:else if name === 'sliders'}
    <!-- Settings. -->
    <path d="M4 6h8M16 6h4M4 12h2M10 12h10M4 18h10M18 18h2" />
    <circle cx="14" cy="6" r="2" />
    <circle cx="8" cy="12" r="2" />
    <circle cx="16" cy="18" r="2" />
  {:else if name === 'plus'}
    <path d="M12 5v14M5 12h14" />
  {:else if name === 'arrow'}
    <!-- Onward: Details on For you. -->
    <path d="M5 12h14M13 6l6 6-6 6" />
  {/if}
</svg>

<style>
  .icon {
    flex: none;
    display: block;
  }
</style>
