import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { connect } from './db.ts';
import { type Verdict, verdict } from './outcome.ts';
import { startPostgres } from './postgres.ts';
import { type StrategyName, startServer } from './server.ts';
import { stolenReplay } from './stolen.ts';
import { type TokenStore, twoTabRefresh } from './tabs.ts';

const PAIRS = Number(process.argv[2] ?? 200);
const LATENCY_MS = 30; // one-way, so a refresh is in flight for at least 60 ms
const GAPS_MS = [0, 20, 100, 3000];
const STORES: TokenStore[] = ['shared', 'per-tab'];
const GRACE_MS = 10_000;

// Each row: a server strategy, and whether the tabs take a cross-tab lock before refreshing.
const ROWS: { name: string; strategy: StrategyName; lock: boolean }[] = [
  { name: 'read-then-update', strategy: 'read-then-update', lock: false },
  { name: 'strict', strategy: 'strict', lock: false },
  { name: 'strict + tab lock', strategy: 'strict', lock: true },
  { name: 'grace 10 s', strategy: 'grace', lock: false },
];

type Cell = { row: string; store: TokenStore; gapMs: number } & Record<Verdict, number>;

const postgres = await startPostgres();
const cells: Cell[] = [];

for (const [r, { name, strategy, lock }] of ROWS.entries()) {
  const url = await postgres.createDatabase(`measure_${r}`);
  const db = connect(url);
  const server = await startServer({ db, strategy, graceMs: GRACE_MS });
  for (const store of STORES) {
    for (const gapMs of GAPS_MS) {
      const cell: Cell = { row: name, store, gapMs, 'signed-in': 0, 'signed-out': 0, forked: 0 };
      // Short gaps run one pair at a time; the 3 s gap runs 25 pairs at once to finish in minutes.
      const batch = gapMs >= 1000 ? 25 : 1;
      for (let done = 0; done < PAIRS; done += batch) {
        const n = Math.min(batch, PAIRS - done);
        const pairs = await Promise.all(
          Array.from({ length: n }, (_, k) =>
            twoTabRefresh(
              { baseUrl: server.url, store, gapMs, latencyMs: LATENCY_MS, lock },
              `u${done + k}`,
            ),
          ),
        );
        for (const pair of pairs) cell[await verdict(db, pair)]++;
      }
      cells.push(cell);
    }
  }
  await server.close();
  await db.end();
}

// The window's price: a thief replays the stolen token some seconds after the user's tab refreshed.
const stolenUrl = await postgres.createDatabase('measure_stolen');
const stolenDb = connect(stolenUrl);
const stolenServer = await startServer({ db: stolenDb, strategy: 'grace', graceMs: GRACE_MS });
const replays = [];
for (const afterMs of [5_000, 11_000]) {
  replays.push({ afterMs, ...(await stolenReplay(stolenServer.url, afterMs)) });
}
await stolenServer.close();
await stolenDb.end();

const pg = await postgres.version();
await postgres.stop();

const pad = (s: string, n: number) => s.padEnd(n);
console.log(
  `${PAIRS} two-tab refreshes per cell, ${LATENCY_MS} ms one-way latency, grace window ${GRACE_MS / 1000} s`,
);
for (const store of STORES) {
  console.log(`\n${store} token: signed out (forked) by gap between the tabs`);
  console.log(pad('strategy', 19) + GAPS_MS.map((g) => pad(`${g} ms`, 10)).join(''));
  for (const { name } of ROWS) {
    const row = GAPS_MS.map((gapMs) => {
      const c = cells.find((x) => x.row === name && x.store === store && x.gapMs === gapMs);
      return pad(c ? `${c['signed-out']}${c.forked ? ` (${c.forked})` : ''}` : '-', 10);
    });
    console.log(pad(name, 19) + row.join(''));
  }
}
console.log('\nstolen token replayed after the real refresh, grace window 10 s');
for (const r of replays) {
  console.log(
    `${pad(`${r.afterMs / 1000} s later`, 19)}${r.status} ${r.thiefGotUsersToken ? "thief holds the user's live token" : r.error}${r.familyRevoked ? ', family revoked' : ''}`,
  );
}
const machine = `${process.platform} ${release()} ${process.arch}, ${cpus().length} cores, Node ${process.version}, Postgres ${pg}`;
console.log(`\n${machine}`);

await mkdir('results', { recursive: true });
await writeFile(
  'results/measure.json',
  `${JSON.stringify({ pairs: PAIRS, latencyMs: LATENCY_MS, graceMs: GRACE_MS, machine, date: new Date().toISOString(), cells, replays }, null, 2)}\n`,
);
