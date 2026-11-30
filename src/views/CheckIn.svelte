<script lang="ts">
  import { BASELINE_MONTHS, baselineOf, lines, type Line, type Review } from '../lib/rec/checkin';
  import { loadReviews, runReview } from '../lib/rec/review';
  import { back } from '../lib/router.svelte';
  import { app } from '../lib/state.svelte';

  let reviews = $state<Review[]>([]);
  let loaded = $state(false);
  let shown = $state('');
  let running = $state(false);
  let progress = $state('');
  let error = $state('');
  let copied = $state('');

  async function load() {
    reviews = await loadReviews();
    if (!reviews.some((review) => review.month === shown)) shown = reviews[0]?.month ?? '';
    loaded = true;
  }

  $effect(() => {
    void app.version;
    load().catch((reason: unknown) => {
      error = reason instanceof Error ? reason.message : String(reason);
      loaded = true;
    });
  });

  const review = $derived(reviews.find((candidate) => candidate.month === shown));
  const rows = $derived(review ? lines(review, app.profiles) : []);
  const place = $derived(review ? baselineOf(reviews.map((candidate) => candidate.month), review.month) : null);

  const monthName = (month: string) => {
    const [year, number] = month.split('-').map(Number);
    return new Date(year, number - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  };
  const day = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' });
  const standing = (line: Line) => (line.standing === 'on' ? 'On target' : line.standing === 'off' ? 'Short of target' : 'Not enough to say');

  async function again() {
    if (!review || running) return;
    running = true;
    error = '';
    progress = '';
    try {
      await runReview(review.month, Date.now(), { onStep: (text) => (progress = text) });
      await load();
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason);
    } finally {
      running = false;
      progress = '';
    }
  }

  /** The numbers as plain text, to paste into the conversation. */
  const resultsText = (value: Review) =>
    [
      `Monthly check-in, ${monthName(value.month)}, run ${new Date(value.at).toISOString()}`,
      ...lines(value, app.profiles).map((line) => `${line.label}: ${line.value} (target ${line.target}; ${standing(line).toLowerCase()}; ${line.sample})`),
    ].join('\n');

  async function copy() {
    if (!review) return;
    try {
      await navigator.clipboard.writeText(resultsText(review));
      copied = 'Copied.';
    } catch {
      copied = 'Copying was blocked. Select the text below instead.';
    }
  }
</script>

<p class="back"><button type="button" class="link" onclick={() => back({ name: 'settings' })}>← Settings</button></p>
<h1>Monthly check-in</h1>
<p class="lede">
  On the first launch of each month the app looks back at the month before: it hides some of your ratings and checks how well the
  recommender would have found them, next to review scores alone, and adds up what you did with the picks. Every number shows how
  much it is based on. Nothing here changes the recommender.
</p>

{#if error}<p class="warn" role="alert">{error}</p>{/if}

{#if !loaded}
  <p class="muted">Loading…</p>
{:else if !review}
  <div class="panel pad">
    <p>
      There is no check-in yet. The first one is made on the first launch of next month, for the month just ended, once picks
      have been shown and reacted to.
    </p>
  </div>
{:else}
  {#if reviews.length > 1}
    <label class="month">
      <span class="muted small">Month</span>
      <select bind:value={shown}>
        {#each reviews as option (option.month)}
          <option value={option.month}>{monthName(option.month)}</option>
        {/each}
      </select>
    </label>
  {/if}

  <section aria-labelledby="numbers">
    <h2 id="numbers">{monthName(review.month)}</h2>
    <p class="small muted">
      Run on {day(review.at)}.
      {#if place?.baseline}
        Baseline month {place.number} of {BASELINE_MONTHS}: the targets are starting values, and nothing adjusts itself.
      {/if}
    </p>
    <ul class="panel numbers">
      {#each rows as line (line.label)}
        <li class:off={line.standing === 'off'}>
          <div class="top">
            <span class="label">{line.label}</span>
            <span class="value">{line.value}</span>
          </div>
          <p class="small muted">Target: {line.target}. <strong class="standing" class:on={line.standing === 'on'}>{standing(line)}.</strong></p>
          <p class="small muted">Based on {line.sample}.</p>
        </li>
      {/each}
    </ul>
  </section>

  <section aria-labelledby="changes">
    <h2 id="changes">Changes made</h2>
    <div class="panel pad"><p class="small">None. The recommender does not adjust itself yet.</p></div>
  </section>

  <div class="actions">
    <button type="button" class="secondary" disabled={running} onclick={again}>{running ? 'Working…' : 'Run this check-in again'}</button>
    <button type="button" class="secondary" onclick={copy}>Copy results</button>
  </div>
  {#if running && progress}<p class="small muted" role="status">{progress}</p>{/if}
  {#if copied}<p class="small muted" role="status">{copied}</p>{/if}
  <pre class="results small">{resultsText(review)}</pre>
  <p class="small muted">The results are summaries: no titles and no individual ratings.</p>
{/if}

<style>
  .back {
    margin: -0.5rem 0 0.25rem;
  }
  .lede {
    margin: 0.5rem 0 1rem;
    color: var(--muted);
  }
  .warn {
    color: var(--warn);
  }
  section {
    margin-top: 1.25rem;
  }
  .pad {
    padding: 0.9rem 1rem;
  }
  .month {
    display: grid;
    gap: 0.25rem;
    margin-top: 0.5rem;
  }
  .numbers {
    margin: 0.5rem 0 0;
    padding: 0;
    list-style: none;
  }
  .numbers li {
    padding: 0.75rem 1rem;
  }
  .numbers li + li {
    border-top: 1px solid var(--line);
  }
  .numbers p {
    margin: 0.15rem 0 0;
  }
  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.25rem 1rem;
  }
  .label {
    font-weight: 600;
  }
  .value {
    font-size: 1.05rem;
    font-weight: 600;
  }
  .standing {
    color: var(--warn);
    font-weight: 600;
  }
  .standing.on {
    color: var(--good);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin-top: 1.25rem;
  }
  .results {
    margin: 0.75rem 0 0;
    padding: 0.75rem;
    overflow-x: auto;
    white-space: pre-wrap;
    border: 1px solid var(--line);
    border-radius: 0.5rem;
    background: var(--panel);
  }
</style>
