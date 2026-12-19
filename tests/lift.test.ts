import { readdirSync, readFileSync } from 'node:fs';
import fc from 'fast-check';
import {
  createState,
  deserialize,
  type EngineConfig,
  type EngineState,
  endEpisode,
  explain,
  type LiftType,
  observe,
  predict,
  serialize,
  shouldReveal,
  validateConfig,
} from 'oracular';
import { describe, expect, it } from 'vitest';
import {
  fixtureConfig,
  LAST_WITH_REMOVED_LIFTS,
  REMOVED_LIFTS,
} from '../scripts/state-fixtures.mjs';
import { LIFT_TYPES, REMOVED_LIFT_TYPES } from '../src/config';
import { lift } from '../src/math';
import { assertInvariants, DAY, upgradeConfig } from './helpers';

const T = 1_700_000_000_000;

describe('the lift formula', () => {
  it('is the normalized difference of a rate from its baseline', () => {
    // q = 0.75 against b = 0.25: two thirds of the way from the baseline to 1.
    expect(lift(0.75, 0.25)).toBeCloseTo(2 / 3, 12);
    expect(lift(0.25, 0.75)).toBeCloseTo(-2 / 3, 12);
  });

  it('keeps its arithmetic on both sides and at the endpoints', () => {
    for (const [q, b] of [
      [0.75, 0.25],
      [0.25, 0.75],
      [0.5, 0.5],
      [0, 0],
      [1, 1],
      [1, 0],
      [0, 1],
    ]) {
      const expected =
        q! >= b! ? (b! >= 1 ? 0 : (q! - b!) / (1 - b!)) : b! <= 0 ? 0 : (q! - b!) / b!;
      expect(lift(q!, b!)).toBe(expected);
    }
  });

  it('is neutral at zero, signed, bounded and monotone in the rate', () => {
    const rates = [0, Number.EPSILON, 0.001, 0.1, 0.5, 0.9, 0.999, 1 - Number.EPSILON, 1];
    for (const baseline of rates) {
      expect(lift(baseline, baseline)).toBe(0);
      let previous = -1;
      for (const rate of rates) {
        const value = lift(rate, baseline);
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(-1);
        expect(value).toBeLessThanOrEqual(1);
        expect(value).toBeGreaterThanOrEqual(previous);
        previous = value;
      }
    }
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 999 }), fc.integer({ min: 1, max: 999 }), (q, b) => {
        expect(Math.sign(lift(q / 1000, b / 1000))).toBe(Math.sign(q - b));
      }),
      { seed: 20261020, numRuns: 100 },
    );
  });
});

/** Two successful signal episodes and two unsuccessful episodes without it. */
function train(type?: LiftType): EngineState {
  const config = upgradeConfig(type === undefined ? {} : { learning: { lift: type } });
  let state = createState(config);
  assertInvariants(state);
  for (let i = 0; i < 4; i++) {
    state = observe(state, { name: i < 2 ? 'pricing.viewed' : 'app.opened', at: T + i * DAY });
    assertInvariants(state);
    if (i < 2) {
      state = observe(state, { name: 'upgrade.completed', at: T + i * DAY });
      assertInvariants(state);
    }
    state = endEpisode(state, T + i * DAY);
    assertInvariants(state);
  }
  return state;
}

describe('learning.lift', () => {
  it('has one value, the default', () => {
    expect(LIFT_TYPES).toStrictEqual(['normalized-difference']);
    expect(validateConfig(upgradeConfig({ learning: { lift: 'normalized-difference' } }))).toEqual(
      upgradeConfig({ learning: { lift: 'normalized-difference' } }),
    );
  });

  it('learns, applies and persists', () => {
    const state = train('normalized-difference');
    const at = T + 4 * DAY;
    const signal = explain(state, 'upgrade', at).find((s) => s.signal === 'pricing.viewed')!;
    // gain 2, initial weight 3, lift 2/3, nEff = 1, priorEpisodes = 10.
    expect(signal.learnedWeight).toBeCloseTo(6 * (2 / 3), 12);
    expect(signal.effectiveWeight).toBeCloseTo((30 + 6 * (2 / 3)) / 11, 12);
    const restored = deserialize(serialize(state));
    assertInvariants(restored);
    expect(restored).toStrictEqual(state);
    expect(restored.config.learning).toStrictEqual({ lift: 'normalized-difference' });
    expect(explain(restored, 'upgrade', at)).toStrictEqual(explain(state, 'upgrade', at));
    const next = observe(restored, { name: 'pricing.viewed', at });
    assertInvariants(next);
    expect(next.intents.upgrade!.contributions['pricing.viewed']!.alpha).toBeCloseTo(
      signal.effectiveWeight,
      12,
    );
  });

  it('keeps a weight at the prior when there is no contrast', () => {
    let state = createState(upgradeConfig());
    assertInvariants(state);
    state = observe(state, { name: 'pricing.viewed', at: T });
    assertInvariants(state);
    state = observe(state, { name: 'upgrade.completed', at: T });
    assertInvariants(state);
    const signal = explain(state, 'upgrade', T).find((s) => s.signal === 'pricing.viewed')!;
    expect(signal.effectiveWeight).toBe(3);
    const unseen = explain(state, 'upgrade', T).find((s) => s.signal === 'limit.hit')!;
    expect(unseen.learnedWeight).toBe(0);
    expect(unseen.effectiveWeight).toBe(2);
  });

  it('leaves the option out of the state unless the config names it, with the same arithmetic', () => {
    expect(explain(train(), 'upgrade', T + 4 * DAY)).toStrictEqual(
      explain(train('normalized-difference'), 'upgrade', T + 4 * DAY),
    );
    expect(train().config.learning).toBeUndefined();
  });

  it('rejects anything else with the config path', () => {
    for (const value of ['unknown', '', null, 7, {}, () => 0, '__proto__']) {
      const config = { ...upgradeConfig(), learning: { lift: value } };
      expect(() => validateConfig(config)).toThrow(TypeError);
      expect(() => validateConfig(config)).toThrow('oracular: config.learning.lift');
      expect(() => createState(config as Parameters<typeof createState>[0])).toThrow(TypeError);
    }
  });
});

/** Balanced groups with a neutral, predictive or anti-predictive pricing signal. */
function trainAssociation(
  association: 'neutral' | 'positive' | 'negative',
  count = 20,
  initial = 3,
  gain = 2,
): EngineState {
  const base = upgradeConfig({ learning: { gain } });
  let state = createState({
    ...base,
    intents: { upgrade: { ...base.intents.upgrade!, signals: { 'pricing.viewed': initial } } },
  });
  assertInvariants(state);
  for (let i = 0; i < count; i++) {
    const withSignal = i < count / 2;
    const outcome =
      association === 'neutral' ? i % 2 === 0 : withSignal === (association === 'positive');
    const at = T + i * DAY;
    state = observe(state, { name: withSignal ? 'pricing.viewed' : 'app.opened', at });
    assertInvariants(state);
    if (outcome) {
      state = observe(state, { name: 'upgrade.completed', at });
      assertInvariants(state);
    }
    state = endEpisode(state, at);
    assertInvariants(state);
  }
  return state;
}

describe('what a weight learns from the lift', () => {
  it('shrinks a neutral signal toward zero for either initial sign', () => {
    for (const initial of [3, -3]) {
      const state = trainAssociation('neutral', 20, initial);
      const signal = explain(state, 'upgrade', T + 20 * DAY)[0]!;
      expect([signal.hits, signal.misses]).toStrictEqual([5, 5]);
      expect(signal.learnedWeight).toBe(0);
      // Ten sessions on each side: nEff = 5. The prior keeps 10 / (10 + 5) of its weight.
      expect(signal.effectiveWeight).toBe(initial * (2 / 3));
    }
  });

  it('bounds learned magnitude by gain for either initial sign, including gain below one', () => {
    for (const gain of [0.25, 2, 10]) {
      for (const initial of [3, -3]) {
        const state = trainAssociation('positive', 20, initial, gain);
        const signal = explain(state, 'upgrade', T + 20 * DAY)[0]!;
        expect(signal.learnedWeight).toBeGreaterThan(0);
        expect(Math.abs(signal.learnedWeight)).toBeLessThanOrEqual(gain * Math.abs(initial));
        expect(signal.effectiveWeight).toBeGreaterThanOrEqual(
          Math.min(initial, signal.learnedWeight),
        );
        expect(signal.effectiveWeight).toBeLessThanOrEqual(Math.max(initial, signal.learnedWeight));
      }
    }
  });

  it('turns an anti-predictive signal into evidence against the intent with enough history', () => {
    const count = 200;
    const state = trainAssociation('negative', count);
    const at = T + count * DAY;
    const signal = explain(state, 'upgrade', at)[0]!;
    expect(signal.learnedWeight).toBeLessThan(0);
    expect(signal.learnedWeight).toBeGreaterThanOrEqual(-6);
    expect(signal.effectiveWeight).toBeLessThan(0);
    const next = observe(state, { name: 'pricing.viewed', at });
    assertInvariants(next);
    expect(next.intents.upgrade!.alpha).toBe(state.intents.upgrade!.alpha);
    expect(next.intents.upgrade!.beta).toBeGreaterThan(state.intents.upgrade!.beta);
    expect(predict(next, 'upgrade', at).p).toBeLessThan(predict(state, 'upgrade', at).p);
  });

  it('cannot turn one occurrence into hundreds of evidence units and open the default gate', () => {
    const state = trainAssociation('positive');
    const at = T + 20 * DAY;
    const next = observe(state, { name: 'pricing.viewed', at });
    assertInvariants(next);
    expect(predict(next, 'upgrade', at).evidence).toBeLessThanOrEqual(10 + 6);
    expect(shouldReveal(next, 'upgrade', at)).toBe(false);
  });
});

// ---- the six measures 0.9 to 0.18 accepted beside the default, removed in 0.19 ----

const removedDir = new URL('./fixtures/removed-lift/', import.meta.url);
const stored = (measure: string) => readFileSync(new URL(`${measure}.json`, removedDir), 'utf8');
/** The same scenario and config under the default measure, as 0.17.0 wrote it. */
const defaultStored = readFileSync(
  new URL('./fixtures/state/0.17.0.json', import.meta.url),
  'utf8',
);

describe('the measures removed in 0.19', () => {
  it('are the six the last release accepted, each with a state that release wrote', () => {
    expect(LAST_WITH_REMOVED_LIFTS).toBe('0.18.0');
    expect(REMOVED_LIFT_TYPES).toStrictEqual(REMOVED_LIFTS);
    expect(readdirSync(removedDir).sort()).toStrictEqual(
      REMOVED_LIFTS.map((measure) => `${measure}.json`).sort(),
    );
    for (const measure of REMOVED_LIFTS) expect(LIFT_TYPES).not.toContain(measure);
  });

  describe.each(REMOVED_LIFTS)('%s', (measure) => {
    const text = stored(measure);
    const raw = JSON.parse(text) as {
      config: EngineConfig;
      intents: Record<string, Record<string, unknown> & { alpha: number; beta: number }>;
    };

    it('is refused in a config, by name and with what to do', () => {
      const config = { ...upgradeConfig(), learning: { lift: measure } };
      for (const refuse of [
        () => validateConfig(config),
        () => createState(config as unknown as EngineConfig),
        // The config a state was saved with is refused the same way when the app passes it.
        () => createState(raw.config),
        () => deserialize(text, { config: raw.config }),
      ]) {
        expect(refuse).toThrow(TypeError);
        expect(refuse).toThrow(
          `oracular: config.learning.lift ${JSON.stringify(measure)} was removed in 0.19`,
        );
      }
    });

    it('a state 0.18.0 saved with it loads without a config, every stored number kept', () => {
      expect((raw.config.learning as { lift?: string }).lift).toBe(measure);
      const s = deserialize(text);
      assertInvariants(s);
      // The removed name is dropped from the snapshot and nothing else is.
      expect(s.config).toStrictEqual(validateConfig(fixtureConfig));
      expect(s.config.learning).toStrictEqual({ priorEpisodes: 5 });
      for (const [name, was] of Object.entries(raw.intents)) {
        const is = s.intents[name]!;
        for (const key of [
          'alpha',
          'beta',
          'updatedAt',
          'contributions',
          'learned',
          'episodes',
          'learnedAt',
          'lastRevealedAt',
          'lastOutcomeAt',
          'revealCount',
        ]) {
          expect(is[key as keyof typeof is], `${measure} ${name}.${key}`).toStrictEqual(was[key]);
        }
        // The estimate an app reads right after the upgrade is the one it read before.
        expect(predict(s, name, was.updatedAt as number).p).toBeCloseTo(
          was.alpha / (was.alpha + was.beta),
          12,
        );
      }
      // Written back, the state no longer names the measure, and reads as itself.
      const again = serialize(s);
      expect(again).not.toContain(measure);
      expect(deserialize(again)).toStrictEqual(s);
    });

    it('loads the same with the config the app ships now', () => {
      const s = deserialize(text, { config: fixtureConfig });
      assertInvariants(s);
      expect(s).toStrictEqual(deserialize(text));
    });

    it('learns by the default from then on', () => {
      let s = deserialize(text);
      const reference = deserialize(defaultStored);
      const at = s.episode.lastEventAt! + 1_000;
      // The learned counts do not depend on the measure, so the weights read from them are the
      // ones a state that always ran the default reads.
      const weights = (state: EngineState) =>
        explain(state, 'upgrade', at).map((row) => [
          row.signal,
          row.learnedWeight,
          row.effectiveWeight,
        ]);
      expect(weights(s)).toStrictEqual(weights(reference));
      // The evidence gathered under the old measure stays as it was stored.
      const before = s.intents.upgrade!.alpha;
      expect(before).toBe(raw.intents.upgrade!.alpha);
      s = observe(s, { name: 'export.clicked', at });
      assertInvariants(s);
      s = endEpisode(s, at + 1_000);
      assertInvariants(s);
      expect(deserialize(serialize(s), { config: fixtureConfig })).toStrictEqual(s);
    });
  });

  it('an unknown name in a stored snapshot is still an error without a config', () => {
    const tampered = JSON.parse(stored('risk-ratio'));
    tampered.config.learning.lift = 'not-a-measure';
    expect(() => deserialize(JSON.stringify(tampered))).toThrow(TypeError);
    expect(() => deserialize(JSON.stringify(tampered))).toThrow('oracular: config.learning.lift');
    // With the app's config the snapshot is not read at all.
    expect(deserialize(JSON.stringify(tampered), { config: fixtureConfig })).toStrictEqual(
      deserialize(stored('risk-ratio')),
    );
  });
});
