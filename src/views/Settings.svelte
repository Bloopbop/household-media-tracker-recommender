<script lang="ts">
  import { onMount } from 'svelte';
  import {
    canShareFile,
    combineBackup,
    createBackupFile,
    describeMerge,
    downloadFile,
    recordBackup,
    restoreBackup,
    shareFile,
    ShareRefusedError,
  } from '../lib/backup';
  import { clearCache, exec, getSetting } from '../lib/db';
  import { cachedProviders, fetchProviders, poolBuiltAt } from '../lib/gateway/pool';
  import type { RegionProvider } from '../lib/gateway/tmdb';
  import { logoUrl } from '../lib/gateway/tmdb';
  import { getServiceChoice, setServices } from '../lib/rec/data';
  import { markPoolDue, runRecJob } from '../lib/rec/job';
  import { omdbRemainingToday } from '../lib/gateway/omdb';
  import { clearPosters } from '../lib/gateway/posters';
  import { lastRefreshAt, refreshAll } from '../lib/gateway/refresh';
  import { householdCounts, loadProfiles, saveProfileName } from '../lib/repo';
  import { nav } from '../lib/router.svelte';
  import { app, changed, loadConfig, saveConfig, savePhonePerson } from '../lib/state.svelte';
  import type { ProfileId } from '../lib/types';

  let names = $state({ A: app.profiles.A, B: app.profiles.B });
  let keys = $state({ tmdbKey: app.tmdbKey, omdbKey: app.omdbKey, region: app.region });
  let message = $state({ profiles: '', phone: '', keys: '', refresh: '', backup: '', restore: '', merge: '', cache: '', services: '' });
  let providers = $state<RegionProvider[]>([]);
  let chosenServices = $state(new Set<number>());
  let showAllServices = $state(false);
  let loadingServices = $state(false);
  let pool = $state({ gathered: 0, detailed: 0, builtAt: null as number | null });
  let counts = $state({ titles: 0, ratings: 0, unmatched: 0 });
  let lastBackup = $state<number | null>(null);
  /** How many imported vault notes this phone removed when it updated; 0 when none. */
  let vaultNotesRemoved = $state(0);
  let lastRefresh = $state<number | null>(null);
  let omdbLeft = $state<number | null>(null);
  let storage = $state('');
  let refreshing = $state(false);
  let backupFile = $state<File | null>(null);
  let shareRefused = $state(false);
  let restoreFile = $state<File | null>(null);
  let mergeFile = $state<File | null>(null);
  /** What combining the chosen file would add, in words; '' when nothing. */
  let mergePreview = $state<string | null>(null);
  let merging = $state(false);
  let armed = $state('');

  const when = (at: number | null) =>
    at ? new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never';

  async function loadStatus() {
    counts = await householdCounts();
    const backupAt = await getSetting('last_backup_at');
    lastBackup = backupAt ? Number(backupAt) : null;
    vaultNotesRemoved = Number(await getSetting('vault_notes_removed')) || 0;
    lastRefresh = await lastRefreshAt();
    omdbLeft = await omdbRemainingToday();
    if (navigator.storage?.estimate) {
      const estimate = await navigator.storage.estimate();
      const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
      storage = `${((estimate.usage ?? 0) / 1048576).toFixed(1)} MB used. ${
        persisted ? 'Protected from automatic clearing.' : 'Not yet protected from automatic clearing.'
      }`;
    }
  }

  async function loadRecommendations() {
    providers = await cachedProviders(app.region);
    chosenServices = new Set(await getServiceChoice(app.region));
    const [row] = await exec<{ gathered: number; detailed: number }>(
      `SELECT (SELECT COUNT(*) FROM cache.pool) AS gathered,
              (SELECT COUNT(*) FROM cache.pool p JOIN cache.title_feature f ON f.key = p.key) AS detailed`,
    );
    pool = { gathered: row.gathered, detailed: row.detailed, builtAt: await poolBuiltAt() };
  }

  onMount(() => {
    void loadStatus();
    void loadRecommendations();
  });

  async function loadServices() {
    loadingServices = true;
    message.services = '';
    try {
      providers = await fetchProviders(app.region);
      if (providers.length === 0) message.services = `TMDB lists no services for ${app.region}.`;
    } catch (error) {
      message.services = error instanceof Error ? error.message : String(error);
    } finally {
      loadingServices = false;
    }
  }

  function toggleService(id: number, on: boolean) {
    const next = new Set(chosenServices);
    if (on) next.add(id);
    else next.delete(id);
    chosenServices = next;
  }

  async function saveServices() {
    await setServices(app.region, [...chosenServices]);
    await markPoolDue();
    message.services = chosenServices.size
      ? 'Saved. Picks on these services now rank higher; candidates from them are gathered at the next look.'
      : 'Saved. With none ticked, any streaming service counts.';
    void runRecJob().then(loadRecommendations);
  }

  async function gatherNow() {
    await markPoolDue();
    await runRecJob();
    await loadRecommendations();
  }

  const shownProviders = $derived(
    showAllServices ? providers : providers.filter((provider, index) => index < 24 || chosenServices.has(provider.id)),
  );

  async function saveNames(event: SubmitEvent) {
    event.preventDefault();
    await saveProfileName('A', names.A);
    await saveProfileName('B', names.B);
    app.profiles = await loadProfiles();
    names = { ...app.profiles };
    message.profiles = 'Saved.';
    changed();
  }

  async function choosePhone(person: ProfileId | null) {
    await savePhonePerson(person);
    message.phone = person
      ? `Saved. For you shows ${app.profiles[person]}'s picks and Together.`
      : 'Saved. For you shows both people’s picks and Together.';
  }

  async function saveKeys(event: SubmitEvent) {
    event.preventDefault();
    const regionChanged = keys.region.trim().toUpperCase() !== app.region;
    await saveConfig(keys);
    keys = { tmdbKey: app.tmdbKey, omdbKey: app.omdbKey, region: app.region };
    message.keys = regionChanged ? 'Saved. Availability updates for the new country at the next refresh.' : 'Saved.';
    if (regionChanged) {
      await markPoolDue();
      await loadRecommendations();
    }
  }

  async function refreshNow() {
    refreshing = true;
    message.refresh = '';
    try {
      const summary = await refreshAll((text) => (message.refresh = text));
      const parts = [
        `${summary.tmdb} title${summary.tmdb === 1 ? '' : 's'} updated`,
        `${summary.omdb} score${summary.omdb === 1 ? '' : 's'} updated`,
        `${summary.episodes} episode list${summary.episodes === 1 ? '' : 's'} updated`,
        `${summary.posters} poster${summary.posters === 1 ? '' : 's'} saved`,
      ];
      if (summary.failures) parts.push(`${summary.failures} could not be fetched and will be retried later`);
      message.refresh = summary.stoppedBecause ? `${summary.stoppedBecause} ${parts.join(', ')}.` : `${parts.join(', ')}.`;
    } catch (error) {
      message.refresh = error instanceof Error ? error.message : String(error);
    } finally {
      refreshing = false;
      await loadStatus();
    }
  }

  async function prepareBackup() {
    message.backup = 'Preparing…';
    try {
      backupFile = await createBackupFile();
      message.backup = '';
    } catch (error) {
      message.backup = error instanceof Error ? error.message : String(error);
    }
  }

  async function saveBackup(share: boolean) {
    if (!backupFile) return;
    const name = backupFile.name;
    try {
      if (share) {
        if (!(await shareFile(backupFile))) return;
      } else {
        downloadFile(backupFile);
      }
      await recordBackup();
      const opens = 'It opens only in this app, with Restore below.';
      message.backup = share
        ? `Shared ${name}. Keep a copy somewhere other than this phone. ${opens}`
        : `Saved ${name} to this phone's downloads. Copy it somewhere other than this phone, such as Google Drive or a computer. ${opens}`;
      backupFile = null;
      await loadStatus();
      changed();
    } catch (error) {
      if (error instanceof ShareRefusedError) shareRefused = true;
      message.backup = error instanceof Error ? error.message : String(error);
    }
  }

  async function restore() {
    if (!restoreFile) return;
    if (armed !== 'restore') {
      armed = 'restore';
      return;
    }
    armed = '';
    message.restore = 'Restoring…';
    try {
      const titles = await restoreBackup(restoreFile);
      app.profiles = await loadProfiles();
      names = { ...app.profiles };
      await loadConfig();
      restoreFile = null;
      message.restore = `Restored ${titles} title${titles === 1 ? '' : 's'}.`;
      changed();
      await loadStatus();
    } catch (error) {
      message.restore = error instanceof Error ? error.message : String(error);
    }
  }

  async function previewCombine(file: File | null) {
    mergeFile = file;
    mergePreview = null;
    message.merge = '';
    if (!file) return;
    message.merge = 'Reading the backup…';
    try {
      mergePreview = describeMerge(await combineBackup(file, false));
      message.merge = '';
    } catch (error) {
      mergeFile = null;
      message.merge = error instanceof Error ? error.message : String(error);
    }
  }

  async function combine() {
    if (!mergeFile || merging) return;
    merging = true;
    message.merge = 'Combining…';
    try {
      const added = describeMerge(await combineBackup(mergeFile, true));
      mergeFile = null;
      mergePreview = null;
      message.merge = added ? `Combined: added ${added}.` : 'Nothing new to add.';
      app.slatesVersion++;
      changed();
      await loadStatus();
    } catch (error) {
      message.merge = error instanceof Error ? error.message : String(error);
    } finally {
      merging = false;
    }
  }

  async function clearCachedData() {
    if (armed !== 'cache') {
      armed = 'cache';
      setTimeout(() => (armed = armed === 'cache' ? '' : armed), 4000);
      return;
    }
    armed = '';
    await clearCache();
    await clearPosters();
    message.cache = 'Cached data cleared. It is fetched again at the next refresh.';
    changed();
    await loadStatus();
  }
</script>

<h1>Settings</h1>

<section aria-labelledby="people">
  <h2 id="people">People</h2>
  <form class="panel form" onsubmit={saveNames}>
    <div class="pair">
      <label><span>First person</span><input bind:value={names.A} maxlength="24" required /></label>
      <label><span>Second person</span><input bind:value={names.B} maxlength="24" required /></label>
    </div>
    <div class="actions">
      <button type="submit">Save names</button>
      {#if message.profiles}<span class="muted small" role="status">{message.profiles}</span>{/if}
    </div>
  </form>
  <fieldset class="panel form phone">
    <legend>Whose phone this is</legend>
    <div class="chips">
      <label class="chip"><input id="phone-A" type="radio" name="phone-person" checked={app.phonePerson === 'A'} onchange={() => choosePhone('A')} />{app.profiles.A}</label>
      <label class="chip"><input id="phone-B" type="radio" name="phone-person" checked={app.phonePerson === 'B'} onchange={() => choosePhone('B')} />{app.profiles.B}</label>
      <label class="chip"><input id="phone-both" type="radio" name="phone-person" checked={app.phonePerson === null} onchange={() => choosePhone(null)} />Both of us</label>
    </div>
    <p class="small muted">For you shows this person's picks and Together, and leaves the other person's picks to their own phone. Kept on this phone only: a backup leaves it out.</p>
    {#if message.phone}<p class="small muted" role="status">{message.phone}</p>{/if}
  </fieldset>
</section>

<section aria-labelledby="services">
  <h2 id="services">Data services</h2>
  <form class="panel form" onsubmit={saveKeys}>
    <label>
      <span>TMDB key or token</span>
      <input type="password" bind:value={keys.tmdbKey} autocomplete="off" autocapitalize="off" spellcheck="false" />
    </label>
    <label>
      <span>OMDb key</span>
      <input type="password" bind:value={keys.omdbKey} autocomplete="off" autocapitalize="off" spellcheck="false" />
    </label>
    <label class="short">
      <span>Country for streaming availability</span>
      <input bind:value={keys.region} maxlength="2" autocapitalize="characters" spellcheck="false" />
    </label>
    <p class="muted small">Keys stay on this device. Backups never include them.</p>
    <div class="actions">
      <button type="submit">Save</button>
      {#if message.keys}<span class="muted small" role="status">{message.keys}</span>{/if}
    </div>
  </form>

  <div class="panel form">
    <p class="small">
      Last refresh: {when(lastRefresh)}.
      {#if omdbLeft != null}OMDb lookups left today: {omdbLeft}.{/if}
    </p>
    <div class="actions">
      <button type="button" class="secondary" disabled={refreshing || !app.online} onclick={refreshNow}>
        {refreshing ? 'Refreshing…' : app.online ? 'Refresh now' : 'Needs a network'}
      </button>
      <button type="button" class="link" onclick={clearCachedData}>
        {armed === 'cache' ? 'Tap again to clear' : 'Clear cached data'}
      </button>
    </div>
    {#if message.refresh}<p class="small" role="status">{message.refresh}</p>{/if}
    {#if message.cache}<p class="small" role="status">{message.cache}</p>{/if}
  </div>
</section>

<section aria-labelledby="recommendations">
  <h2 id="recommendations">Recommendations</h2>
  <div class="panel form">
    <p class="small">Your streaming services in {app.region}</p>
    {#if providers.length > 0}
      <div class="services">
        {#each shownProviders as provider (provider.id)}
          <label class="service">
            <input
              type="checkbox"
              checked={chosenServices.has(provider.id)}
              onchange={(event) => toggleService(provider.id, (event.currentTarget as HTMLInputElement).checked)}
            />
            {#if provider.logoPath}<img src={logoUrl(provider.logoPath)} alt="" crossorigin="anonymous" loading="lazy" width="24" height="24" />{/if}
            <span>{provider.name}</span>
          </label>
        {/each}
      </div>
      {#if providers.length > 24}
        <button type="button" class="link" onclick={() => (showAllServices = !showAllServices)}>
          {showAllServices ? 'Show fewer' : `Show all ${providers.length}`}
        </button>
      {/if}
      <div class="actions">
        <button type="button" onclick={saveServices}>Save services</button>
      </div>
    {:else}
      <button type="button" class="secondary" disabled={loadingServices || !app.online || !app.tmdbKey} onclick={loadServices}>
        {loadingServices ? 'Loading…' : `Load the services for ${app.region}`}
      </button>
    {/if}
    {#if message.services}<p class="small" role="status">{message.services}</p>{/if}
    <p class="muted small">Picks you can stream on these rank higher. With none ticked, any streaming service counts.</p>
  </div>

  <div class="panel form">
    <p class="small">
      {pool.gathered.toLocaleString()} candidates gathered, {pool.detailed.toLocaleString()} with details{pool.builtAt
        ? `; last gathered ${when(pool.builtAt)}`
        : ''}. They are gathered again every week.
    </p>
    {#if app.recStatus}<p class="small muted" aria-live="polite">{app.recStatus}</p>{/if}
    <div class="actions">
      <button type="button" class="secondary" disabled={!app.online || !app.tmdbKey || app.recStatus !== ''} onclick={gatherNow}>
        Gather candidates now
      </button>
    </div>
    <p class="small">
      <a {...nav({ name: 'rec-compare' })}>Picks compared</a> · <a {...nav({ name: 'rec-check' })}>Recommendation check</a> · <a {...nav({ name: 'check-in' })}>Monthly check-in</a>
    </p>
  </div>
</section>

<section aria-labelledby="backup">
  <h2 id="backup">Backup</h2>
  <div class="panel form">
    <p class="small">
      {counts.titles} title{counts.titles === 1 ? '' : 's'} and {counts.ratings} rating{counts.ratings === 1 ? '' : 's'} on this
      device. Last backup: {when(lastBackup)}.
    </p>
    {#if backupFile}
      <div class="actions">
        <button type="button" onclick={() => saveBackup(false)}>Save the file</button>
        {#if !shareRefused && canShareFile(backupFile)}
          <button type="button" class="secondary" onclick={() => saveBackup(true)}>Share…</button>
        {/if}
      </div>
    {:else}
      <button type="button" onclick={prepareBackup}>Make a backup</button>
    {/if}
    {#if message.backup}<p class="small" role="status">{message.backup}</p>{/if}
  </div>

  <div class="panel form">
    <label>
      <span>Restore from a backup file</span>
      <input
        type="file"
        onchange={(event) => {
          restoreFile = (event.currentTarget as HTMLInputElement).files?.[0] ?? null;
          armed = '';
          message.restore = '';
        }}
      />
    </label>
    {#if restoreFile}
      <button type="button" class={armed === 'restore' ? 'danger' : ''} onclick={restore}>
        {armed === 'restore' ? 'Tap again: this replaces everything on this device' : 'Restore'}
      </button>
    {/if}
    {#if message.restore}<p class="small" role="status">{message.restore}</p>{/if}
    <p class="muted small">Restoring keeps this device's keys and launch count.</p>
  </div>

  <div class="panel form" id="combine">
    <label>
      <span>Combine with the other phone</span>
      <input
        type="file"
        onchange={(event) => previewCombine((event.currentTarget as HTMLInputElement).files?.[0] ?? null)}
      />
    </label>
    {#if mergeFile && mergePreview != null}
      {#if mergePreview}
        <p class="small">Combining adds {mergePreview} from the other phone. Nothing on this phone is deleted.</p>
        <button type="button" disabled={merging} onclick={combine}>Combine</button>
      {:else}
        <p class="small">Nothing new: this phone already has everything in that backup.</p>
      {/if}
    {/if}
    {#if message.merge}<p class="small" role="status">{message.merge}</p>{/if}
    <p class="muted small">
      Until the phones sync, use this to share what each of you entered. Every few days, make a backup on one phone, send the file to
      the other and combine it there, then do the same the other way round. When both phones changed the same rating or status,
      the later change is kept. Combining never deletes: something deleted on one phone comes back from the other.
    </p>
  </div>
</section>

<section aria-labelledby="history">
  <h2 id="history">Your history</h2>
  <div class="panel form">
    <p class="small">
      <a {...nav({ name: 'import' })}>Import from the vault</a> · <a {...nav({ name: 'agree', person: 'A' })}>Review shared ratings</a>
    </p>
    {#if vaultNotesRemoved > 0}
      <p class="muted small" id="vault-notes-removed">
        {vaultNotesRemoved === 1 ? '1 note' : `${vaultNotesRemoved} notes`} imported from the vault
        {vaultNotesRemoved === 1 ? 'was' : 'were'} removed from this phone. The vault's notes are no longer imported.
      </p>
    {/if}
  </div>
</section>

<section aria-labelledby="device">
  <h2 id="device">This device</h2>
  <div class="panel form">
    {#if storage}<p class="small">{storage}</p>{/if}
    <p class="small"><a {...nav({ name: 'device-check' })}>Device check</a> · <a {...nav({ name: 'about' })}>About and data credits</a></p>
    <p class="muted small">Version {__APP_VERSION__}</p>
  </div>
</section>

<style>
  h1 {
    margin-bottom: 1rem;
  }
  section {
    margin-bottom: 1.5rem;
  }
  .form {
    display: grid;
    gap: 0.75rem;
    margin-bottom: 0.75rem;
    padding: 1rem;
  }
  .form p {
    margin: 0;
  }
  label {
    display: grid;
    gap: 0.25rem;
  }
  label span {
    font-size: 0.85rem;
    color: var(--muted);
  }
  .phone {
    min-width: 0;
    margin: 0 0 0.75rem;
  }
  /* Floated, the legend sits inside the panel as its first row. */
  .phone legend {
    float: left;
    padding: 0;
    font-size: 0.85rem;
    color: var(--muted);
  }
  .chip {
    display: inline-flex;
  }
  .pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.75rem;
  }
  .short input {
    max-width: 6rem;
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
  .service span {
    font-size: 0.9rem;
    color: var(--text);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem;
  }
</style>
