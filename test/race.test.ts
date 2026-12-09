import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { verdict } from '../src/outcome.ts';
import { type Postgres, startPostgres } from '../src/postgres.ts';
import type { StrategyName } from '../src/server.ts';
import { type PairOptions, twoTabRefresh } from '../src/tabs.ts';
import { serve } from './helpers.ts';

const PAIRS = 20;
const LATENCY_MS = 30;

let postgres: Postgres;
before(async () => {
  postgres = await startPostgres();
});
after(async () => {
  await postgres.stop();
});

/** Runs PAIRS two-tab refreshes one after another and counts each verdict. */
async function count(strategy: StrategyName, tabs: Omit<PairOptions, 'baseUrl' | 'latencyMs'>) {
  const app = await serve(postgres, { strategy, graceMs: 10_000 });
  const counts = { 'signed-in': 0, 'signed-out': 0, forked: 0 };
  try {
    for (let i = 0; i < PAIRS; i++) {
      const pair = await twoTabRefresh(
        { ...tabs, baseUrl: app.url, latencyMs: LATENCY_MS },
        `u${i}`,
      );
      counts[await verdict(app.db, pair)]++;
    }
  } finally {
    await app.stop();
  }
  return counts;
}

describe('two tabs refreshing together, 30 ms one-way latency', () => {
  test('strict: tabs 0 ms and 20 ms apart sign out every time with a shared token', async () => {
    assert.equal((await count('strict', { store: 'shared', gapMs: 0 }))['signed-out'], PAIRS);
    assert.equal((await count('strict', { store: 'shared', gapMs: 20 }))['signed-out'], PAIRS);
  });

  test('strict: a shared token stops colliding once the first refresh has landed', async () => {
    assert.equal((await count('strict', { store: 'shared', gapMs: 150 }))['signed-in'], PAIRS);
  });

  test('strict: a per-tab copy signs out even when the tabs are 300 ms apart', async () => {
    assert.equal((await count('strict', { store: 'per-tab', gapMs: 300 }))['signed-out'], PAIRS);
  });

  test('read-then-update: simultaneous tabs mostly fork the family instead of signing out', async () => {
    const c = await count('read-then-update', { store: 'shared', gapMs: 0 });
    assert.equal(c['signed-in'], 0);
    assert.ok(c.forked > PAIRS / 2, `forked ${c.forked} of ${PAIRS}`);
  });

  test('grace: no pair signs out, shared or per-tab', async () => {
    for (const tabs of [
      { store: 'shared', gapMs: 0 },
      { store: 'shared', gapMs: 20 },
      { store: 'per-tab', gapMs: 300 },
    ] as const) {
      assert.equal((await count('grace', tabs))['signed-in'], PAIRS, JSON.stringify(tabs));
    }
  });

  test('strict + a cross-tab lock: no pair signs out either', async () => {
    for (const tabs of [
      { store: 'shared', gapMs: 0, lock: true },
      { store: 'per-tab', gapMs: 300, lock: true },
    ] as const) {
      assert.equal((await count('strict', tabs))['signed-in'], PAIRS, JSON.stringify(tabs));
    }
  });
});
