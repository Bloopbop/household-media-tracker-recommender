<script lang="ts">
  import { refreshAll } from '../lib/gateway/refresh';
  import { asksForRefresh, changeSummary, lines, meanPulse, monthName, standings, type Pulses, type Review } from '../lib/rec/checkin';
  import { sweepOffer } from '../lib/rec/sweep';
  import { loadCard, markDone } from '../lib/rec/pulse';
  import { nav } from '../lib/router.svelte';
  import { app } from '../lib/state.svelte';

  /** The latest review and its pulse answers, while its check-in has not been marked done on this phone. */
  let card = $state<{ review: Review; pulses: Pulses } | null>(null);
  let latest = 0;

  /** The month whose sweep this phone has not done yet (trigger 11), or null. */
  let sweep = $state<string | null>(null);

  // Read again when anything in the household's records changes: a new review, an answer, Done.
  $effect(() => {
    void app.version;
    const mine = ++latest;
    void Promise.all([loadCard(), sweepOffer().catch(() => null)])
      .then(([next, offer]) => {
        if (mine !== latest) return;
        card = next;
        sweep = offer;
      })
      // The card is a convenience: if it cannot be read, For you simply shows none.
      .catch(() => undefined);
  });

  const count = $derived(card ? standings(lines(card.review, app.profiles, card.pulses)) : null);
  const change = $derived(card ? changeSummary(card.review) : null);
  const answers = $derived.by(() => {
    if (!card) return '';
    const { A, B } = app.profiles;
    const given = meanPulse(card.pulses).n;
    if (given === 0) return 'Neither of you has answered the pulse yet.';
    if (given === 2) return 'Both of you have answered the pulse.';
    return card.pulses.A != null ? `${A} has answered the pulse; ${B} has not.` : `${B} has answered the pulse; ${A} has not.`;
  });

  /** Data health asked for a refresh (trigger 10): the card offers to start it. */
  const refreshAsked = $derived(card ? asksForRefresh(card.review) : false);
  let refreshing = $state(false);
  let refreshed = $state('');

  async function refreshNow() {
    refreshing = true;
    refreshed = '';
    try {
      const summary = await refreshAll((text) => (app.refreshStatus = text));
      refreshed = summary.stoppedBecause
        ? `${summary.stoppedBecause} ${summary.tmdb} updated so far; the rest follows at the next refresh.`
        : `Refreshed: ${summary.tmdb} title${summary.tmdb === 1 ? '' : 's'}' details updated.`;
    } catch (error) {
      refreshed = error instanceof Error ? error.message : String(error);
    } finally {
      app.refreshStatus = '';
      refreshing = false;
    }
  }

  async function hide() {
    if (card) await markDone(card.review.month).catch(() => undefined);
  }
</script>

{#if card && count}
  <section class="card panel" aria-labelledby="checkin-card-heading" id="checkin-card">
    <h2 id="checkin-card-heading">{monthName(card.review.month)} check-in</h2>
    <p>The month's numbers are ready, with one question for each of you.</p>
    <p class="small muted">
      {count.on} on target · {count.off} short of target · {count.none} not enough to say.
      <span id="checkin-card-pulse">{answers}</span>
    </p>
    {#if change}<p class="small" id="checkin-card-change">{change}</p>{/if}
    {#if refreshed}<p class="small" role="status" id="checkin-card-refreshed">{refreshed}</p>{/if}
    <div class="actions">
      <a class="button" {...nav({ name: 'check-in' })}>Open the check-in</a>
      {#if sweep === card.review.month}<a class="button secondary" id="checkin-card-sweep" {...nav({ name: 'sweep' })}>Mark what you've seen</a>{/if}
      {#if refreshAsked}
        <button type="button" class="secondary" id="checkin-card-refresh" disabled={refreshing || !app.online || !app.tmdbKey} onclick={refreshNow}>
          {refreshing ? 'Refreshing…' : app.online ? 'Refresh now' : 'Needs a network'}
        </button>
      {/if}
      <button type="button" class="secondary" onclick={hide}>Hide</button>
    </div>
  </section>
{/if}

<style>
  .card {
    margin: 0 0 1.25rem;
    padding: 0.9rem 1rem;
  }
  h2 {
    margin: 0 0 0.35rem;
    font-size: 1.05rem;
  }
  p {
    margin: 0.2rem 0 0;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin-top: 0.75rem;
  }
</style>
