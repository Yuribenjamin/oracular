import {
  createState,
  deserialize,
  type EngineConfig,
  type EngineState,
  endEpisode,
  markRevealed,
  observe,
  predict,
  serialize,
  settleState,
  shouldReveal,
} from 'oracular';
import { describe, expect, it } from 'vitest';
import { assertInvariants, DAY, HOUR, MINUTE } from './helpers';

// One user, ten years, through the calls an app makes: restore and settle at every launch, observe
// during the session, ask the gate after each event, reveal, sometimes end the session by hand.
// The property tests cover short generated traces under many configs; this is one config over a
// long history, for what only shows with time: a state that grows, a number that drifts out of
// range, a restart that changes the result, a wrong device clock the engine never recovers from.
//
// The user opens the app on about half the days, one to three times, for two to seven events, and
// now and then stays away for one to four months. About one event in eighty carries a stamp from
// a device clock that is up to 400 days off.
//
// The seed is fixed so every run is the same; `LONG_RUN_SEED=<n> npm test` explores another one.
// Nothing here measures speed: the suite has no timing assertion, by the roadmap's choice. The
// run's own cost is `assertInvariants` after every operation, which is why it is this size.

const T0 = Date.UTC(2026, 0, 1);
const DAYS = 3650;

const config: EngineConfig = {
  episodeTimeout: 30 * MINUTE,
  learning: { halfLife: 90 * DAY },
  intents: {
    upgrade: {
      prior: 0.05,
      priorStrength: 10,
      halfLife: 7 * DAY,
      signals: {
        'pricing.viewed': 3,
        'limit.hit': 2,
        'export.clicked': 1,
        'invite.sent': 1.5,
        'plan.downgraded': -4,
      },
      outcome: 'upgrade.completed',
      attribution: 3 * DAY,
      reveal: { threshold: 0.3, cooldown: 3 * DAY },
    },
    churn: {
      prior: 0.1,
      priorStrength: 20,
      halfLife: 14 * DAY,
      signals: {
        'billing.opened': 2,
        'cancel.viewed': 4,
        'support.contacted': 1,
        'seat.removed': 2.5,
      },
      outcome: 'subscription.cancelled',
      reveal: { threshold: 0.4, cooldown: 7 * DAY },
    },
    stuck: {
      prior: 0.2,
      priorStrength: 5,
      halfLife: 2 * HOUR,
      saturate: false,
      signals: { 'action.undone': 2, 'error.shown': 3, 'help.searched': 1 },
      outcome: 'help.opened',
      reveal: { threshold: 0.5, cooldown: HOUR },
    },
  },
};

const INTENTS = Object.keys(config.intents);
const SIGNALS = Object.values(config.intents).flatMap((intent) => Object.keys(intent.signals));
const OUTCOMES = Object.values(config.intents).flatMap((intent) => intent.outcome ?? []);
// Events no intent declares, 'constructor' among them: it exists on Object.prototype.
const NOISE = ['page.viewed', 'menu.opened', 'search.typed', 'constructor'];

describe('ten years of one user', () => {
  it('keeps every number in range, the state the same size, and every restart invisible', () => {
    let seed = Number(process.env.LONG_RUN_SEED ?? 20261219) >>> 0;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const below = (n: number): number => Math.floor(random() * n);
    const pick = <T>(items: readonly T[]): T => items[below(items.length)] as T;
    const eventName = (): string => {
      const r = random();
      return r < 0.7 ? pick(SIGNALS) : r < 0.95 ? pick(NOISE) : pick(OUTCOMES);
    };

    // `restored` goes through storage at every launch, as an app's state does. `straight` takes
    // the same operations and is never serialized. They must agree to the byte at every launch,
    // which is also what checks `straight`: the invariants run on `restored` alone.
    let restored = createState(config);
    let straight = createState(config);
    assertInvariants(restored);
    const apply = (operation: (state: EngineState) => EngineState): void => {
      restored = operation(restored);
      assertInvariants(restored);
      straight = operation(straight);
    };

    const count = { launches: 0, events: 0, wrongStamps: 0, reveals: 0, absences: 0 };
    const bytesByYear: number[][] = [];
    let at = T0;
    // Correctly stamped events since the last wrong one.
    let inOrder = 0;

    for (let day = 0; day < DAYS; day++) {
      const r = random();
      if (r < 0.004) {
        // Gone for one to four months.
        day += 30 + below(90);
        count.absences++;
        continue;
      }
      if (r < 0.45) continue;
      at = Math.max(at, T0 + day * DAY) + below(2 * HOUR);

      const sessions = 1 + below(3);
      for (let session = 0; session < sessions; session++) {
        at += MINUTE + below(3 * HOUR);

        // A launch: what was saved loads, saves again to the same bytes, and is settled.
        const saved = serialize(restored);
        const loaded = deserialize(saved, { config });
        assertInvariants(loaded);
        expect(serialize(loaded) === saved, `day ${day}: a loaded state saves differently`).toBe(
          true,
        );
        expect(serialize(straight) === saved, `day ${day}: restarts changed the state`).toBe(true);
        restored = loaded;
        count.launches++;
        const launchedAt = at;
        apply((state) => settleState(state, launchedAt));

        const events = 2 + below(6);
        for (let e = 0; e < events; e++) {
          at += 1 + below(MINUTE);
          // A device clock that is wrong for one event: up to 400 days behind, or ahead.
          const wrong = random();
          let stamp = at;
          if (wrong < 0.008) stamp = at - DAY - below(400 * DAY);
          else if (wrong < 0.012) stamp = at + DAY + below(400 * DAY);
          const event = { name: eventName(), at: stamp };
          apply((state) => observe(state, event));
          count.events++;
          if (stamp === at) inOrder++;
          else {
            inOrder = 0;
            count.wrongStamps++;
          }
          // Two events in a row on the right time put the engine back on it, whatever came before.
          if (inOrder >= 2) {
            expect(restored.clock, `day ${day}: the clock did not recover`).toEqual({
              at,
              behindAt: null,
            });
          }

          // The app asks the gate after each event, at the device's real time.
          for (const intent of INTENTS) {
            const { p, lower, confidence } = predict(restored, intent, at);
            const inRange = [p, lower, confidence].every((value) => value >= 0 && value <= 1);
            expect(inRange && lower <= p, `day ${day}: ${intent} out of range`).toBe(true);
            if (shouldReveal(restored, intent, at)) {
              const revealedAt = at;
              apply((state) => markRevealed(state, intent, revealedAt));
              count.reveals++;
            }
          }
        }
        if (random() < 0.3) {
          const endedAt = at;
          apply((state) => endEpisode(state, endedAt));
        }
      }

      const year = Math.floor(day / 365);
      bytesByYear[year] ??= [];
      bytesByYear[year].push(serialize(restored).length);
    }

    expect(serialize(straight) === serialize(restored), 'restarts changed the final state').toBe(
      true,
    );

    // The run did what it says: a decade of launches, events, wrong stamps, reveals and absences.
    // Loose floors, so that another seed passes them too.
    expect(count.launches).toBeGreaterThan(2000);
    expect(count.events).toBeGreaterThan(10_000);
    expect(count.wrongStamps).toBeGreaterThan(50);
    expect(count.reveals).toBeGreaterThan(50);
    expect(count.absences).toBeGreaterThan(2);

    // The stored state does not grow with history. The second half of the decade is the size of
    // the first, and the largest state of all is within half of the first half's mean: what
    // varies is the open episode and the episodes waiting under `attribution`, both bounded.
    const mean = (years: number[][]): number => {
      const days = years.flat();
      return days.reduce((a, b) => a + b, 0) / days.length;
    };
    expect(bytesByYear.length).toBe(10);
    const early = mean(bytesByYear.slice(0, 5));
    expect(mean(bytesByYear.slice(5))).toBeLessThan(early * 1.05);
    expect(Math.max(...bytesByYear.flat())).toBeLessThan(early * 1.5);
  }, 120_000);
});
