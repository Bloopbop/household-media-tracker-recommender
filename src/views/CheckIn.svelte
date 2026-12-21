<script lang="ts">
  import {
    backupReminder,
    BASELINE_MONTHS,
    baselineOf,
    balanceWords,
    decisionLines,
    EXPLORATION,
    FATIGUE,
    lines,
    monthName,
    NO_PULSES,
    RELEVANCE,
    resultsText,
    standingWords,
    type Calibrations,
    type Pulses,
    type Review,
  } from '../lib/rec/checkin';
  import { doneMonth, loadPulses, markDone, PULSE_HIGH, PULSE_LOW, PULSE_QUESTION, PULSE_SCORES, savePulse } from '../lib/rec/pulse';
  import { applyReview } from '../lib/rec/job';
  import { loadCalibrations, loadExploratorySlots, loadFatigueDays, loadRelevance, loadWeights } from '../lib/rec/modelstate';
  import { calibrated } from '../lib/rec/calibration';
  import { activeWeights } from '../lib/rec/engine';
  import { balanceOf, type Balance } from '../lib/rec/backtest';
  import { loadReviews, runReview } from '../lib/rec/review';
  import { getSetting } from '../lib/db';
  import { back, nav } from '../lib/router.svelte';
  import { app } from '../lib/state.svelte';
  import { PROFILE_IDS, type ProfileId } from '../lib/types';

  let reviews = $state<Review[]>([]);
  let loaded = $state(false);
  let shown = $state('');
  let running = $state(false);
  let progress = $state('');
  let error = $state('');
  let copied = $state('');
  let pulses = $state<Pulses>({ ...NO_PULSES });
  let pulseNote = $state('');
  /** The latest month marked done on this phone, and when the last backup was made. */
  let done = $state<string | undefined>();
  let lastBackup = $state<number | null>(null);
  /** The relevance weight in force on this phone. */
  let relevance = $state<number | null>(null);
  /** The days a title is shown without a reaction before it rests, on this phone. */
  let fatigueDays = $state<number | null>(null);
  /** How many of the 20 picks are exploratory, on this phone. */
  let exploratorySlots = $state<number | null>(null);
  /** The balance of the parts in force, on this phone. */
  let balance = $state<Balance | null>(null);
  /** Each rater's score calibration in force, on this phone. */
  let calibrations = $state<Calibrations>({});

  async function load() {
    reviews = await loadReviews();
    if (!reviews.some((review) => review.month === shown)) shown = reviews[0]?.month ?? '';
    done = await doneMonth();
    const backupAt = await getSetting('last_backup_at');
    lastBackup = backupAt ? Number(backupAt) : null;
    relevance = await loadRelevance();
    fatigueDays = await loadFatigueDays();
    exploratorySlots = await loadExploratorySlots();
    balance = balanceOf(activeWeights(await loadWeights()));
    calibrations = await loadCalibrations();
    loaded = true;
  }

  $effect(() => {
    void app.version;
    load().catch((reason: unknown) => {
      error = reason instanceof Error ? reason.message : String(reason);
      loaded = true;
    });
  });

  let pulseReads = 0;

  /** Reads a month's answers. A read that finishes after a newer one, or after a tap, is ignored. */
  async function readPulses(month: string) {
    const mine = ++pulseReads;
    const next = await loadPulses(month);
    if (mine === pulseReads && shown === month) pulses = next;
  }

  // The answers of the month shown, read again after any change to the household's records (a combine adds the other phone's).
  $effect(() => {
    void app.version;
    const month = shown;
    if (!month) {
      pulseReads++;
      pulses = { ...NO_PULSES };
      return;
    }
    readPulses(month).catch((reason: unknown) => {
      error = reason instanceof Error ? reason.message : String(reason);
    });
  });

  const review = $derived(reviews.find((candidate) => candidate.month === shown));
  const rows = $derived(review ? lines(review, app.profiles, pulses) : []);
  const place = $derived(review ? baselineOf(reviews.map((candidate) => candidate.month), review.month) : null);
  const isLatest = $derived(review != null && reviews[0]?.month === review.month);
  const isDone = $derived(review != null && done != null && done >= review.month);
  const backup = $derived(backupReminder(lastBackup, Date.now()));

  const day = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' });

  async function again() {
    if (!review || running) return;
    running = true;
    error = '';
    progress = '';
    try {
      const result = await runReview(review.month, Date.now(), { onStep: (text) => (progress = text) });
      await load();
      // A changed setting reaches the picks at once, not at the next launch.
      void applyReview(result);
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason);
    } finally {
      running = false;
      progress = '';
    }
  }

  async function answer(person: ProfileId, score: number) {
    if (!review) return;
    const month = review.month;
    error = '';
    pulseNote = '';
    // Shown at once; a read that began before this tap must not put the old answer back.
    pulseReads++;
    pulses = { ...pulses, [person]: score };
    try {
      await savePulse(month, person, score);
      pulseNote = `Saved ${app.profiles[person]}'s answer.`;
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason);
      await readPulses(month).catch(() => undefined);
    }
  }

  async function finish() {
    if (!review) return;
    try {
      await markDone(review.month);
      back({ name: 'recommend' });
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason);
    }
  }

  async function copy() {
    if (!review) return;
    try {
      await navigator.clipboard.writeText(resultsText(review, app.profiles, pulses));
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
  much it is based on. From the fourth month on it may also change how varied the picks are, and in any month, when titles'
  details are missing or out of date, it has the refresh fetch those first: Changes made says when it does.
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
      <select bind:value={shown} onchange={() => (pulseNote = '')}>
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
        Baseline month {place.number} of {BASELINE_MONTHS}: the targets are starting values, and nothing about the picks adjusts
        itself.
      {:else if place}
        Check-in {place.number}: past the baseline months, so a number short of its target can change the recommender, as
        Changes made says.
      {/if}
    </p>
    <ul class="panel numbers">
      {#each rows as line (line.label)}
        <li class:off={line.standing === 'off'}>
          <div class="top">
            <span class="label">{line.label}</span>
            <span class="value">{line.value}</span>
          </div>
          <p class="small muted">Target: {line.target}. <strong class="standing" class:on={line.standing === 'on'}>{standingWords(line)}.</strong></p>
          {#if line.chance}<p class="small muted">Chance level: {line.chance}, what a random order of the same list would score.</p>{/if}
          <p class="small muted">Based on {line.sample}.</p>
        </li>
      {/each}
    </ul>
  </section>

  <section aria-labelledby="changes">
    <h2 id="changes">Changes made</h2>
    <div class="panel pad" id="changes-made">
      {#each decisionLines(review, app.profiles) as text (text)}
        <p class="small">{text}</p>
      {/each}
      <p class="small muted">
        The relevance weight sets how much a pick's fit with your taste counts against how different it is from the picks above
        it: lower means more variety. It moves a step of {RELEVANCE.step.toFixed(2)} at a time, between {RELEVANCE.min.toFixed(2)} and
        {RELEVANCE.max.toFixed(2)}{#if relevance != null}, and is {relevance.toFixed(2)} on this phone now{/if}.
      </p>
      <p class="small muted" id="weights">
        Each pick's score blends its fit with your taste (content), what TMDB recommends alongside titles you rated
        (collaborative) and review scores (quality). A search of the balance moves each part by 0.10 at most{#if balance}. On this
          phone: {balanceWords(balance)}{/if}.
      </p>
      {#if Object.keys(calibrations).length}
        <p class="small muted" id="calibration">
          Score calibration: a pick scoring 0.80 has, on this phone's fit, a
          {[
            ...(['A', 'B'] as const).filter((rater) => calibrations[rater]).map((rater) => `${Math.round(100 * calibrated(calibrations[rater]!, 0.8))}% chance of ${app.profiles[rater]}'s liking it`),
            ...(calibrations.US ? [`${Math.round(100 * calibrated(calibrations.US, 0.8))}% chance of a liked rating together`] : []),
          ].join(', ')}.
        </p>
      {/if}
      <p class="small muted" id="exploratory-slots">
        Exploratory picks are titles too new for many ratings, or well reviewed from genres you watch less. They start at
        {EXPLORATION.start} of the 20 and move one at a time, between {EXPLORATION.min} and {EXPLORATION.max}{#if exploratorySlots != null}. On this
          phone it is {exploratorySlots} now{/if}.
      </p>
      <p class="small muted" id="fatigue-days">
        A title shown on {FATIGUE.start} separate days without a reaction rests for 30 days, or after {FATIGUE.stale} days while the
        picks are going stale{#if fatigueDays != null}. On this phone it is {fatigueDays} days now{/if}.
      </p>
    </div>
  </section>

  <section aria-labelledby="pulse">
    <h2 id="pulse">Monthly pulse</h2>
    <div class="panel pad">
      <p>{PULSE_QUESTION}</p>
      <p class="small muted">
        One tap each, from 1 ({PULSE_LOW.toLowerCase()}) to 5 ({PULSE_HIGH.toLowerCase()}). You can change it. Each of you can answer on your
        own phone: combining the phones brings the answers together.
      </p>
      {#each PROFILE_IDS as person (person)}
        <div class="pulse" role="group" aria-label={`${app.profiles[person]}'s pulse`}>
          <span class="who">{app.profiles[person]}</span>
          <div class="taps">
            {#each PULSE_SCORES as score (score)}
              <button
                type="button"
                class="tap"
                id={`pulse-${person}-${score}`}
                aria-pressed={pulses[person] === score}
                onclick={() => answer(person, score)}>{score}</button
              >
            {/each}
          </div>
        </div>
      {/each}
      {#if pulseNote}<p class="small muted" role="status" id="pulse-note">{pulseNote}</p>{/if}
    </div>
  </section>

  <section aria-labelledby="backup-reminder">
    <h2 id="backup-reminder">Backup</h2>
    <div class="panel pad">
      <p id="backup-status" class:warn={backup.overdue}>{backup.text}</p>
      <p class="small muted">
        Make a backup after each check-in. <a {...nav({ name: 'settings' })}>Settings</a> has Make a backup, and Combine with the other phone.
      </p>
    </div>
  </section>

  {#if isLatest}
    {#if isDone}
      <p class="small muted" id="checkin-done">Marked done on this phone. The card on For you comes back with next month's check-in.</p>
    {:else}
      <div class="actions">
        <button type="button" id="checkin-done-button" onclick={finish}>Done</button>
      </div>
    {/if}
  {/if}

  <div class="actions">
    <button type="button" class="secondary" disabled={running} onclick={again}>{running ? 'Working…' : 'Run this check-in again'}</button>
    <button type="button" class="secondary" onclick={copy}>Copy results</button>
  </div>
  {#if running && progress}<p class="small muted" role="status">{progress}</p>{/if}
  {#if copied}<p class="small muted" role="status">{copied}</p>{/if}
  <pre class="results small">{resultsText(review, app.profiles, pulses)}</pre>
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
  .pulse {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    margin-top: 0.75rem;
  }
  .who {
    font-weight: 600;
  }
  .taps {
    display: flex;
    gap: 0.4rem;
  }
  .tap {
    min-width: 2.75rem;
    border-color: var(--line);
    background: transparent;
    color: inherit;
    font-weight: 500;
  }
  .tap[aria-pressed='true'] {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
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
