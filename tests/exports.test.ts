import { readFileSync } from 'node:fs';
import * as api from 'oracular';
import { expect, it } from 'vitest';

it('exports exactly the public surface', () => {
  expect(Object.keys(api).sort()).toStrictEqual(
    [
      'RECORD_VERSION',
      'STATE_VERSION',
      'createEndRecord',
      'createRecord',
      'createState',
      'deserialize',
      'endEpisode',
      'episodeClosed',
      'evaluate',
      'evidenceToReveal',
      'explain',
      'inspect',
      'markRevealed',
      'ms',
      'observe',
      'predict',
      'serialize',
      'settleState',
      'shouldReveal',
      'validateConfig',
    ].sort(),
  );
  expect(api.STATE_VERSION).toBe(4);
  expect(api.RECORD_VERSION).toBe(1);
});

// The 1.0 promise (docs/guide/stability.md, rule 6): the state format changes only in a major.
// A release reads its own state version and the next one, so with one version per major a state
// moves between any two releases of that major in both directions. A second version inside a
// major would break that, which is why this table has one row per major.
const STATE_VERSION_OF_MAJOR: Record<number, number> = { 1: 4 };

it('keeps one state version for a whole major', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  };
  const major = Number(pkg.version.split('.')[0]);
  expect(
    STATE_VERSION_OF_MAJOR[major],
    `major ${major} has no row: add it when that major starts`,
  ).toBeDefined();
  expect(api.STATE_VERSION).toBe(STATE_VERSION_OF_MAJOR[major]);
});
