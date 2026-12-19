import type { EngineState } from 'oracular';

/**
 * Which clock a store runs on. `'wall'`: the device clock, the default. `'custom'`: `now` was
 * supplied. `'steady'` and `'held'` belong to `clock: 'history'`, which is deprecated, and go
 * away with it: `'steady'` is the monotonic
 * timer anchored to the device clock (the resume gap was accepted, or nothing was stored);
 * `'held'` is the same timer continuing from the saved history, after a resume gap that was
 * refused or a timer that is missing or failed.
 */
export type ClockStatus = 'wall' | 'steady' | 'held' | 'custom';

export interface ClockOptions {
  now?: () => number;
  clock?: 'wall' | 'history';
  monotonicNow?: () => number;
  maxResumeGap?: number;
}

export interface StoreClock {
  now(): number;
  /** Capture the time now; under the history clock, resolve it against restored history when the operation replays. */
  capture(): () => number;
  restore(state: EngineState): void;
  status(): ClockStatus;
}

/** Latest history anchor, including episode closes that do not advance the event clock. */
function latest(state: EngineState): number | null {
  let at = state.clock.at;
  for (const intent of Object.values(state.intents)) {
    for (const value of [
      intent.updatedAt,
      intent.learnedAt,
      ...intent.pending.map((p) => p.endedAt),
    ]) {
      if (value !== null && (at === null || value > at)) at = value;
    }
  }
  return at;
}

/**
 * The store's clock. `now`, when given, is the clock. Otherwise the device clock, read at each
 * call, unless `clock: 'history'` asks for the monotonic timer anchored to saved history.
 */
export function storeClock(opts: ClockOptions): StoreClock {
  const history = opts.clock === 'history';
  if (opts.clock !== undefined && opts.clock !== 'wall' && !history) {
    throw new TypeError("@oracular/react: clock must be 'wall' or 'history'");
  }
  if (!history && (opts.monotonicNow !== undefined || opts.maxResumeGap !== undefined)) {
    // Options of the history clock: without it they would be ignored, and a store that was set
    // up for that clock would run on the other one without a word.
    throw new TypeError(
      "@oracular/react: monotonicNow and maxResumeGap belong to clock: 'history'; pass it with them",
    );
  }
  const maxResumeGap = opts.maxResumeGap ?? 30 * 864e5;
  if (!Number.isFinite(maxResumeGap) || maxResumeGap < 0) {
    throw new RangeError('@oracular/react: maxResumeGap must be a finite nonnegative duration');
  }
  const custom = opts.now;
  if (custom !== undefined || !history) {
    // Read at each call, so a clock replaced after the store was created (a test's) is followed.
    const read = custom ?? (() => Date.now());
    const fixed: ClockStatus = custom === undefined ? 'wall' : 'custom';
    return {
      now: read,
      capture: () => {
        const at = read();
        return () => at;
      },
      restore: () => {},
      status: () => fixed,
    };
  }
  const wall = Date.now();
  const timer = opts.monotonicNow ?? globalThis.performance?.now.bind(globalThis.performance);
  const read = (): number => {
    try {
      return timer?.() ?? Number.NaN;
    } catch {
      return Number.NaN;
    }
  };
  const origin = read();
  let status: ClockStatus = Number.isFinite(wall) && Number.isFinite(origin) ? 'steady' : 'held';
  let base = Number.isFinite(wall) ? wall : 0;
  let elapsed = 0;
  const tick = (): number => {
    const next = read() - origin;
    if (Number.isFinite(next) && next >= elapsed) elapsed = next;
    else status = 'held';
    return elapsed;
  };
  return {
    now: () => base + tick(),
    capture: () => {
      const stamp = tick();
      return () => base + stamp;
    },
    status: () => status,
    restore: (state) => {
      const at = latest(state);
      if (at === null) return;
      const gap = wall - at;
      if (status === 'steady' && gap >= 0 && gap <= maxResumeGap) base = wall;
      else {
        base = at;
        status = 'held';
      }
    },
  };
}
