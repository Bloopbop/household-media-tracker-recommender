<script lang="ts">
  // Choosing the streaming services, on a page of its own: Settings shows the
  // ones chosen and links here.
  import { onMount } from 'svelte';
  import { cachedProviders, fetchProviders } from '../lib/gateway/pool';
  import { logoUrl, type RegionProvider } from '../lib/gateway/tmdb';
  import { getServiceChoice, setServices } from '../lib/rec/data';
  import { markPoolDue, runRecJob } from '../lib/rec/job';
  import { back } from '../lib/router.svelte';
  import { app } from '../lib/state.svelte';

  /** The services shown before Show all: TMDB lists the most-used first. */
  const FIRST_SHOWN = 24;

  let providers = $state<RegionProvider[]>([]);
  let chosen = $state(new Set<number>());
  let showAll = $state(false);
  let loading = $state(false);
  let loaded = $state(false);
  let message = $state('');

  const shown = $derived(showAll ? providers : providers.filter((provider, index) => index < FIRST_SHOWN || chosen.has(provider.id)));

  onMount(async () => {
    providers = await cachedProviders(app.region);
    chosen = new Set(await getServiceChoice(app.region));
    loaded = true;
  });

  async function load() {
    loading = true;
    message = '';
    try {
      providers = await fetchProviders(app.region);
      if (providers.length === 0) message = `TMDB lists no services for ${app.region}.`;
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    } finally {
      loading = false;
    }
  }

  function toggle(id: number, on: boolean) {
    const next = new Set(chosen);
    if (on) next.add(id);
    else next.delete(id);
    chosen = next;
  }

  async function save() {
    await setServices(app.region, [...chosen]);
    await markPoolDue();
    message = chosen.size
      ? 'Saved. Picks on these services now rank higher; candidates from them are gathered at the next look.'
      : 'Saved. With none ticked, any streaming service counts.';
    void runRecJob();
  }
</script>

<p class="back"><button type="button" class="link" onclick={() => back({ name: 'settings' })}>← Settings</button></p>
<h1>Streaming services</h1>
<p class="lede">The services you have in {app.region}. Picks you can stream on these rank higher. With none ticked, any streaming service counts.</p>

{#if loaded}
  {#if providers.length > 0}
    <div class="services" role="group" aria-label="Streaming services in {app.region}">
      {#each shown as provider (provider.id)}
        <label class="service">
          <input
            type="checkbox"
            checked={chosen.has(provider.id)}
            onchange={(event) => toggle(provider.id, (event.currentTarget as HTMLInputElement).checked)}
          />
          {#if provider.logoPath}<img src={logoUrl(provider.logoPath)} alt="" crossorigin="anonymous" loading="lazy" width="24" height="24" />{/if}
          <span>{provider.name}</span>
        </label>
      {/each}
    </div>
    {#if providers.length > FIRST_SHOWN}
      <button type="button" class="link more" onclick={() => (showAll = !showAll)}>
        {showAll ? 'Show fewer' : `Show all ${providers.length}`}
      </button>
    {/if}
    <div class="save">
      <button type="button" onclick={save}>Save services</button>
      <span class="small muted">{chosen.size === 0 ? 'None ticked' : `${chosen.size} ticked`}</span>
    </div>
  {:else}
    <button type="button" class="secondary" disabled={loading || !app.online || !app.tmdbKey} onclick={load}>
      {loading ? 'Loading…' : `Load the services for ${app.region}`}
    </button>
    {#if !app.tmdbKey}<p class="small muted">The list comes from TMDB: add a TMDB key in Settings first.</p>{/if}
  {/if}
  {#if message}<p class="small" role="status">{message}</p>{/if}
{/if}

<style>
  .back {
    margin: -0.5rem 0 0.25rem;
  }
  .lede {
    margin: 0.5rem 0 1rem;
    color: var(--muted);
  }
  .services {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr));
    gap: 0.4rem 0.75rem;
  }
  .service {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 2.75rem;
    font-size: 0.9rem;
  }
  .service input {
    width: 1.25rem;
    height: 1.25rem;
    min-height: 1.25rem;
    flex: none;
  }
  .service img {
    border-radius: 0.3rem;
    flex: none;
  }
  .more {
    margin-top: 0.5rem;
  }
  /* Save stays in reach at the foot of the screen while the list scrolls. */
  .save {
    position: sticky;
    bottom: calc(var(--tabbar-h) + env(safe-area-inset-bottom));
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin: 1rem -1rem 0;
    padding: 0.75rem 1rem;
    border-top: 1px solid var(--line);
    background: var(--bg);
  }
</style>
