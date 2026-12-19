import { creditPending, deferEpisode, settlePending } from './attribution';
import { expectTimestamp, resolveLearning, validateEvent } from './config';
import {
  emptyEpisode,
  episodeRecord,
  extendEpisode,
  markResolved,
  markSeen,
  occurrences,
  timedOutAt,
} from './episode';
import { applySignal, decayIntent, resetToPrior } from './intent';
import { recordEpisode, signalWeights } from './learning';
import { repeatFactor } from './math';
import { getIntentState, requireState } from './state';
import type { EngineState, IntentEvent, IntentState } from './types';
import { hasOwn } from './util';

/**
 * Feeds one event to the engine.
 *
 * For every intent the event is a signal of: decay its evidence to `event.at`, then add the
 * signal's effective weight to α (positive) or β (negative) and remember the signal for this
 * episode. Repeats within an episode saturate: the n-th occurrence of a signal adds
 * `w × log2(1 + 1/n)`, counted since the episode started or the intent's outcome last arrived.
 * That is the default when `config.episodeTimeout` is set, and `IntentConfig.saturate` overrides
 * it either way; otherwise every occurrence adds all of `w`. For every intent the event is the
 * outcome of: give the signals remembered since the episode started or the outcome last arrived a
 * hit and count the episode toward the base rate (a repeated outcome with nothing seen since
 * counts nothing, unless `IntentConfig.episodePerOutcome` makes every outcome an episode of its
 * own for the intent), credit
 * the closed episodes still waiting under `IntentConfig.attribution` by `2^(−age / halfLife)`
 * each, record `lastOutcomeAt`, and (by default) reset the evidence to the prior. Any event opens
 * or extends the current episode; an idle gap longer than `config.episodeTimeout` closes the
 * previous episode first.
 *
 * The clock. An event at or after the latest event time moves the engine's clock there, and
 * anything stamped ahead of it (a reveal stamped by a clock that was ahead) is pinned to it. An
 * event stamped *behind* the clock counts now, at the clock's time, and its stamp is held: if the
 * next event is also behind the clock, the clock was corrected, and every anchor ahead of the
 * held stamp moves back to it so decay and cooldowns resume from the corrected time; if the next
 * event is at or after the clock, the held stamp was one glitch and nothing moved. So one event
 * stamped years ahead cannot hold an intent past the two events that follow it, and one stamped
 * years behind cannot wipe the evidence or close the session.
 *
 * @param state - The current state. Not mutated.
 * @param event - `name` is matched against every intent's signals and outcome; `at` is the
 *   event's timestamp, in the same unit as your durations; `props` are accepted and ignored,
 *   and never stored.
 * @returns The next state. Intents the event does not touch keep their stored numbers; their
 *   decay is applied when they are next read or updated.
 * @throws `TypeError` when `state` is not an engine state, or the event has no non-empty
 *   `name`, no finite `at`, or a `props` that is not a plain object.
 * @example
 * ```ts
 * let state = createState(config);
 * state = observe(state, { name: 'pricing.viewed', at: Date.now() });
 * state = observe(state, { name: 'upgrade.completed', at: Date.now() }); // outcome
 * ```
 */
export function observe(state: EngineState, event: IntentEvent): EngineState {
  const { name, at: stamp } = validateEvent(event);
  const synced = syncClock(requireState(state), stamp);
  let s = synced.state;
  const at = synced.at;

  const closeAt = timedOutAt(s.episode, s.config.episodeTimeout, at);
  if (closeAt !== null) s = closeEpisode(s, closeAt);

  const learning = resolveLearning(s.config);
  const intents: Record<string, IntentState> = { ...s.intents };
  let episode = extendEpisode(s.episode, at);

  for (const [intentName, intent] of Object.entries(s.config.intents)) {
    const isSignal = hasOwn(intent.signals, name);
    const isOutcome = intent.outcome === name;
    if (!isSignal && !isOutcome) continue;

    let is = getIntentState(s, intentName, intent);
    is = decayIntent(is, intent, at);
    is = settlePending(is, intent, learning, at);

    if (isSignal) {
      const { effective } = signalWeights(is, intent, learning, name);
      const n = occurrences(episode, intentName, name) + 1;
      const saturate = intent.saturate ?? s.config.episodeTimeout !== undefined;
      const factor = saturate ? repeatFactor(n) : 1;
      is = applySignal(is, intent, name, effective * factor);
      // An event that is also the intent's outcome must not learn from itself.
      if (!isOutcome) episode = markSeen(episode, intentName, name);
    }

    if (isOutcome) {
      // The signals seen since the episode started, or since the intent's outcome last arrived,
      // get the hit. A repeated outcome with no signal seen since is a duplicate, not another
      // episode, so it does not count toward the base rate; with episodePerOutcome every outcome
      // is an episode of its own, and it counts.
      const record = episodeRecord(episode, intentName);
      if (!record.resolved || record.seen.length > 0 || intent.episodePerOutcome === true) {
        is = recordEpisode(is, record.seen, 1);
      }
      is = creditPending(is, intent, at);
      episode = markResolved(episode, intentName);
      is = { ...is, lastOutcomeAt: at };
      if (intent.resetOnOutcome ?? true) is = resetToPrior(is, intent);
    }

    intents[intentName] = is;
  }

  return { ...s, intents, episode };
}

/**
 * Brings restored state up to `at` without recording an event or extending a session. Closes an
 * idle episode at its timeout, settles expired attribution windows, and decays every intent's
 * evidence and learned counts to `at`. Episodes and attribution windows still in progress stay
 * open. Advances the engine clock without confirming a backwards clock correction; an earlier
 * `at` holds at the current clock. Without `episodeTimeout`, the open episode still needs an
 * explicit `endEpisode`.
 *
 * Call after loading state and before making startup decisions. The input is not mutated and
 * time is supplied by the app, so this operation is deterministic. Returns the same state when
 * nothing changes; repeated calls at the same time never count an episode twice.
 *
 * @param state - The current state from `createState` or `deserialize`.
 * @param at - The time to settle at, in the same unit as the configured durations.
 * @throws `TypeError` when `state` is not an engine state or `at` is not finite.
 * @example
 * ```ts
 * const state = settleState(deserialize(saved, { config }), Date.now());
 * ```
 */
export function settleState(state: EngineState, at: number): EngineState {
  let currentState = requireState(state);
  const requestedAt = expectTimestamp(at, 'at');
  // Settlement advances time without supplying an event that could confirm a clock correction.
  const settledAt = Math.max(requestedAt, currentState.clock.at ?? requestedAt);
  if (currentState.clock.at !== settledAt) {
    currentState = { ...currentState, clock: { ...currentState.clock, at: settledAt } };
  }
  const episodeExpiredAt = timedOutAt(
    currentState.episode,
    currentState.config.episodeTimeout,
    settledAt,
  );
  if (episodeExpiredAt !== null) {
    currentState = closeEpisode(currentState, episodeExpiredAt);
  }

  const learning = resolveLearning(currentState.config);
  const intents: Record<string, IntentState> = { ...currentState.intents };
  let changed = false;
  for (const [intentName, intent] of Object.entries(currentState.config.intents)) {
    const previousIntent = getIntentState(currentState, intentName, intent);
    const decayedIntent = decayIntent(previousIntent, intent, settledAt);
    const settledIntent = settlePending(decayedIntent, intent, learning, settledAt);
    intents[intentName] = settledIntent;
    if (settledIntent !== previousIntent) changed = true;
  }

  return changed ? { ...currentState, intents } : currentState;
}

/**
 * Resolves an event's stamp against the clock and says when the event counts. At or after the
 * clock (or the first event): the clock moves to the stamp and every anchor ahead of it is pinned
 * to it. Behind the clock with nothing held: the event counts now, at the clock's time, and the
 * stamp is held. Behind the clock with a stamp already held: two in a row confirm a correction,
 * so everything ahead of the held stamp moves back to it and the event is resolved again from
 * there. At or after the clock with a stamp held: the held one was a glitch, forgotten.
 */
function syncClock(state: EngineState, stamp: number): { state: EngineState; at: number } {
  const { at, behindAt } = state.clock;
  if (at === null || stamp >= at) return { state: pinTo(state, stamp), at: stamp };
  if (behindAt !== null) return syncClock(pinTo(state, behindAt), stamp);
  return { state: { ...state, clock: { at, behindAt: stamp } }, at };
}

const INTENT_ANCHORS = ['updatedAt', 'learnedAt', 'lastRevealedAt', 'lastOutcomeAt'] as const;
const EPISODE_ANCHORS = ['startedAt', 'lastEventAt'] as const;

/** Moves every anchor ahead of `t` back to `t` and sets the clock there; intents nothing moves in keep their objects. */
function pinTo(state: EngineState, t: number): EngineState {
  let intents = state.intents;
  for (const [name, is] of Object.entries(state.intents)) {
    let pinned = pinKeys(is, INTENT_ANCHORS, t);
    if (is.pending.some((p) => p.endedAt > t)) {
      pinned = {
        ...pinned,
        pending: is.pending.map((p) => (p.endedAt > t ? { ...p, endedAt: t } : p)),
      };
    }
    if (pinned !== is) intents = { ...intents, [name]: pinned };
  }
  const episode = pinKeys(state.episode, EPISODE_ANCHORS, t);
  return { ...state, intents, episode, clock: { at: t, behindAt: null } };
}

/** `obj` with every listed key that holds a number above `t` set to `t`; the same object when none does. */
function pinKeys<T extends object>(obj: T, keys: readonly (keyof T)[], t: number): T {
  let out = obj;
  for (const key of keys) {
    const value: unknown = obj[key];
    if (typeof value === 'number' && value > t) out = { ...out, [key]: t };
  }
  return out;
}

/**
 * Ends the current episode at `at`. Every intent whose outcome did not arrive gives a miss to
 * each signal seen this episode and counts the episode toward its base rate, or, with
 * `IntentConfig.attribution` set, holds the episode for the outcome instead. Call it where the app
 * knows the session is over, such as sign-out. Idle sessions need no call: with
 * `config.episodeTimeout` set they close on their own. Do not call it on `pagehide`,
 * `visibilitychange` or when an app goes to the background: a short switch away is not the end
 * of a session, and ending it there gives the signals seen so far a miss and leaves the outcome
 * a minute later with nothing to credit.
 *
 * @param state - The current state. Not mutated.
 * @param at - When the episode ended. If it had already timed out under
 *   `config.episodeTimeout`, it is closed at the moment it timed out instead.
 * @returns The next state with no open episode, or the very same state object when no episode
 *   was open.
 * @throws `TypeError` when `state` is not an engine state or `at` is not a finite number.
 * @example
 * ```ts
 * function signOut() {
 *   state = endEpisode(state, Date.now());
 *   localStorage.setItem('oracular', serialize(state));
 * }
 * ```
 */
export function endEpisode(state: EngineState, at: number): EngineState {
  const s = requireState(state);
  const t = expectTimestamp(at, 'at');
  if (s.episode.startedAt === null) return s;
  const closeAt = timedOutAt(s.episode, s.config.episodeTimeout, t);
  return closeEpisode(s, closeAt ?? t);
}

function closeEpisode(state: EngineState, at: number): EngineState {
  const learning = resolveLearning(state.config);
  const intents: Record<string, IntentState> = { ...state.intents };
  for (const [intentName, intent] of Object.entries(state.config.intents)) {
    const record = episodeRecord(state.episode, intentName);
    // Resolved: the outcome arrived. Signals seen after it stay neutral at the close; they are
    // judged only if another outcome follows them in the same episode. With episodePerOutcome
    // they are a new attempt, judged at the close like a first one; nothing seen is nothing.
    if (record.resolved && (intent.episodePerOutcome !== true || record.seen.length === 0))
      continue;
    let is = getIntentState(state, intentName, intent);
    is = settlePending(is, intent, learning, at);
    is =
      intent.attribution === undefined
        ? recordEpisode(is, record.seen, 0)
        : deferEpisode(is, record.seen, at);
    intents[intentName] = is;
  }
  return { ...state, intents, episode: emptyEpisode() };
}

/**
 * Whether an episode closed between two states: `prev` had an open episode and `next` either
 * has none or has a different one. Useful after `observe` or `endEpisode` to react to a
 * session ending, for example to persist, or to read the misses it produced as
 * `next.intents[x].episodes.misses - prev.intents[x].episodes.misses` (0 for an intent with
 * `attribution` set, whose verdict waits).
 *
 * @param prev - The state before the operation.
 * @param next - The state after it.
 * @returns True when `prev.episode.startedAt` is not null and differs from
 *   `next.episode.startedAt`.
 * @throws `TypeError` when either argument is not an engine state.
 * @example
 * ```ts
 * const next = observe(state, event);
 * if (episodeClosed(state, next)) persist(next);
 * ```
 */
export function episodeClosed(prev: EngineState, next: EngineState): boolean {
  const a = requireState(prev);
  const b = requireState(next);
  return a.episode.startedAt !== null && b.episode.startedAt !== a.episode.startedAt;
}
