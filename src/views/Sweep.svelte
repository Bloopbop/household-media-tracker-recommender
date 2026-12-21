<script lang="ts">
  // The sweep the monthly check-in offers when many picks were titles someone
  // had already seen (trigger 11): well-known titles from the household's top
  // genres, to mark as seen and rate.
  import { onMount } from 'svelte';
  import Poster from '../components/Poster.svelte';
  import RatingPicker from '../components/RatingPicker.svelte';
  import { formatRating } from '../lib/ratings';
  import { monthName } from '../lib/rec/checkin';
  import { loadSweep, markSeen, markSweepDone, sweepOffer, type SweepItem, type SweepWho } from '../lib/rec/sweep';
  import { go, nav } from '../lib/router.svelte';
  import { app } from '../lib/state.svelte';

  let month = $state<string | null>(null);
  let items = $state<SweepItem[]>([]);
  let genres = $state<string[]>([]);
  let loaded = $state(false);
  let error = $state('');
  /** Who is marking: this phone's person, or both of you on a phone both use. */
  let who = $state<SweepWho>(app.phonePerson ?? 'both');
  /** The title being marked, with the rating chosen so far. */
  let open = $state<{ key: string; rating: number | null } | null>(null);
  /** What was saved for each title marked, in words. */
  let saved = $state<Record<string, string>>({});
  let busy = $state(false);

  onMount(async () => {
    try {
      month = await sweepOffer();
      const sweep = await loadSweep();
      items = sweep.items;
      genres = sweep.genres;
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    } finally {
      loaded = true;
    }
  });

  const whoName = (value: SweepWho) => (value === 'both' ? 'both of you' : app.profiles[value]);
  const ratingLabel = $derived(who === 'both' ? 'Your agreed rating' : `${app.profiles[who]}'s rating`);

  async function save(item: SweepItem, rating: number | null) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      await markSeen(item, who, rating);
      saved = { ...saved, [item.key]: `Seen by ${whoName(who)}${rating != null ? `, rated ${formatRating(rating)}` : ''}.` };
      open = null;
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    } finally {
      busy = false;
    }
  }

  async function done() {
    if (month) await markSweepDone(month);
    go({ name: 'recommend' });
  }
</script>

<p class="back"><a {...nav({ name: 'recommend' })}>← For you</a></p>
<h1>Titles you may have seen</h1>
<p class="lede">
  {#if month}The {monthName(month)} check-in found that many picks were titles you had already seen.{/if}
  Mark the ones you have watched, and rate them if you like: the picks then leave them out and learn from them.
  {#if genres.length}These are well-known titles in {genres.join(', ')}, your most-rated genres.{/if}
</p>

{#if error}<p class="warn" role="alert">{error}</p>{/if}

{#if !loaded}
  <p class="muted">Loading…</p>
{:else if items.length === 0}
  <div class="panel pad">
    <p>There are no titles to list yet: they come from the candidates the app has gathered, which need a network and a TMDB key.</p>
  </div>
{:else}
  <fieldset class="who">
    <legend>Who is marking</legend>
    <div class="chips">
      <label class="chip"><input type="radio" bind:group={who} value="A" />{app.profiles.A}</label>
      <label class="chip"><input type="radio" bind:group={who} value="B" />{app.profiles.B}</label>
      <label class="chip"><input type="radio" bind:group={who} value="both" />Both of us</label>
    </div>
  </fieldset>

  <ul class="sweep">
    {#each items as item (item.key)}
      <li class="panel" data-key={item.key}>
        <span class="thumb"><Poster path={item.posterPath} name={item.name} size="w92" /></span>
        <div class="body">
          <p class="name">{item.name}{#if item.year}{' '}<span class="muted">({item.year})</span>{/if}</p>
          <p class="small muted">{item.genre}</p>
          {#if saved[item.key]}
            <p class="small done" role="status">{saved[item.key]}</p>
          {:else if open?.key === item.key}
            <RatingPicker bind:value={open.rating} label={ratingLabel} />
            <div class="actions">
              <button type="button" disabled={busy || open.rating == null} onclick={() => save(item, open?.rating ?? null)}>Save</button>
              <button type="button" class="secondary" disabled={busy} onclick={() => save(item, null)}>Save without a rating</button>
            </div>
          {:else}
            <div class="actions">
              <button type="button" class="secondary" onclick={() => (open = { key: item.key, rating: null })}>Seen it</button>
            </div>
          {/if}
        </div>
      </li>
    {/each}
  </ul>
{/if}

{#if loaded}
  <div class="finish">
    <button type="button" id="sweep-done" onclick={done}>Done</button>
    <p class="small muted">Done takes the offer off the check-in card. The next check-in can offer another, a month on.</p>
  </div>
{/if}

<style>
  .back {
    margin: -0.5rem 0 0.25rem;
  }
  .lede {
    margin: 0.5rem 0 1rem;
    color: var(--muted);
  }
  .pad {
    padding: 0.9rem 1rem;
  }
  .who {
    margin: 0 0 1rem;
    padding: 0;
    border: none;
  }
  .who legend {
    margin-bottom: 0.4rem;
    font-size: 0.9rem;
    color: var(--muted);
  }
  .sweep {
    display: grid;
    gap: 0.6rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .sweep li {
    display: flex;
    gap: 0.75rem;
    padding: 0.6rem;
  }
  .thumb {
    flex: none;
    width: 3.5rem;
  }
  .body {
    flex: 1;
    min-width: 0;
  }
  .name {
    margin: 0;
    font-weight: 600;
  }
  .body p {
    margin: 0.1rem 0 0;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin-top: 0.5rem;
  }
  .done {
    margin-top: 0.4rem;
  }
  .finish {
    margin-top: 1.25rem;
  }
</style>
