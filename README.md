# token-rotation

[![ci](https://github.com/fullstack-school/token-rotation/actions/workflows/ci.yml/badge.svg)](https://github.com/fullstack-school/token-rotation/actions/workflows/ci.yml) [![Node 24.7+](https://img.shields.io/badge/node-24.7%2B-2f6f4f)](https://nodejs.org) [![Article](https://img.shields.io/badge/article-fullstack.school-2f6f4f)](https://fullstack.school/refresh-token-rotation-race-condition/) [![Open in Codespaces](https://img.shields.io/badge/open_in-Codespaces-24292f?logo=github&logoColor=white)](https://codespaces.new/fullstack-school/token-rotation)

A refresh token service on real Postgres, hit by two simulated browser tabs refreshing at once, counting how often rotation with reuse detection signs the user out, and what a grace window and a cross-tab lock change.

```console
$ npm run measure
200 two-tab refreshes per cell, 30 ms one-way latency, grace window 10 s

shared token: signed out (forked) by gap between the tabs
strategy           0 ms      20 ms     100 ms    3000 ms   
read-then-update   16 (184)  200       0         0         
strict             200       200       1         0         
strict + tab lock  0         0         0         0         
grace 10 s         0         0         0         0         

per-tab token: signed out (forked) by gap between the tabs
strategy           0 ms      20 ms     100 ms    3000 ms   
read-then-update   19 (181)  200       200       200       
strict             200       200       200       200       
strict + tab lock  0         0         0         0         
grace 10 s         0         0         0         0         

stolen token replayed after the real refresh, grace window 10 s
5 s later          200 thief holds the user's live token
11 s later         401 reuse_detected, family revoked

linux 6.12.68+ x64, 8 cores, Node v24.23.0, Postgres 18.7
```

## What it shows

Measured on 9 December 2026 on an AMD EPYC 7B13 (8 cores), Linux 6.12, Node 24.23.0, Postgres 18.7, 200 pairs per cell, 30 ms one-way latency. A number in brackets counts pairs that forked the family: both tabs stayed signed in with two different live tokens.

- Strict rotation signed out 200 of 200 pairs of tabs 0 ms and 20 ms apart. With a token each tab reads at send time the collisions stop once the first refresh has landed (1 of 200 at 100 ms, 0 at 3 s); with a per-tab copy in memory every pair signs out, even 3 s apart.
- A consume written as look up, insert, then mark used forked the family in 184 of 200 simultaneous pairs, so reuse detection never fired.
- A 10 s grace window that returns the same successor signed out 0 pairs in every cell, and so did a cross-tab lock in front of strict rotation. The window's price: a stolen token replayed 5 s after the real refresh got the user's live token; at 11 s it revoked the family. The article is [Refresh token rotation race condition: what logs out every tab](https://fullstack.school/refresh-token-rotation-race-condition/).

## Run it

Needs Node 24.7 or later. Postgres comes from the `embedded-postgres` package: no Docker, no identity provider.

<!-- run -->
```console
$ npm test
…
ℹ pass 14
ℹ fail 0
…
```

`npm run measure` runs every cell in the table and writes `results/measure.json`; `npm run measure -- 1000` runs more pairs per cell. It takes about 10 minutes at 200.

## Use it in your project

Claim the token with one conditional `UPDATE`, and when the claim loses, forgive the previous token for a few seconds by handing back the successor it already got. The successor is an HMAC of its parent, so the server can return it again without storing it.

<!-- include: src/strategies/grace.ts#graceWindow -->
```ts
const { rows } = await tx.query(
  `select t.family_id, f.revoked_at,
          clock_timestamp() - t.used_at < make_interval(secs => $2::float8 / 1000) as in_window,
          s.used_at is null as successor_live
     from refresh_tokens t
     join families f on f.id = t.family_id
     left join refresh_tokens s on s.hash = $3 and s.parent_hash = t.hash
    where t.hash = $1`,
  [hash, graceMs, hashToken(next)],
);
const token = rows[0];
if (!token) return { ok: false, reason: 'unknown' };
if (token.revoked_at) return { ok: false, reason: 'revoked' }; // logout closes the window
if (token.in_window && token.successor_live) {
  return { ok: true, refresh: next, status: 'grace' }; // the same successor, no new token
}
await revokeFamily(tx, token.family_id, 'reuse');
return { ok: false, reason: 'reuse_detected' };
```

## How it works

| File | What it does |
|---|---|
| [`src/server.ts`](src/server.ts) | `POST /login`, `/refresh` and `/logout` on `node:http`, with the consume strategy picked at start |
| [`src/strategies/`](src/strategies) | `read-then-update` (look up, insert, mark used), `strict` (an atomic claim, reuse revokes the family) and `grace` (strict plus the window) |
| [`src/tabs.ts`](src/tabs.ts) | Two tabs of one browser refreshing over HTTP: a `shared` token read at send time (a cookie) or a `per-tab` copy in memory, an optional cross-tab lock, a one-way latency |
| [`src/outcome.ts`](src/outcome.ts) | Reads the family after a pair: signed in, signed out (a 401 or a revoked family) or forked (two live tokens) |
| [`src/stolen.ts`](src/stolen.ts) | A thief replays the user's old token some seconds after the user refreshed |
| [`src/measure.ts`](src/measure.ts) | Runs every cell and the stolen-token replays |

The lock in `src/tabs.ts` is a promise chain inside one process, standing in for `navigator.locks.request` across real tabs: the tab that waited checks whether the token changed while it waited, and skips its own refresh if it did.

## What the tests prove

- `test/rotation.test.ts`: under strict rotation a used token presented again revokes the family, and the newest token with it; an unknown token is refused.
- With the grace window, a second request for the same parent gets the same successor and revokes nothing; after the window the replay revokes the family; a grandparent is reuse even inside the window; logout closes the window.
- A stolen token replayed inside the window gets the user's live token, and replayed after it revokes the family.
- `test/race.test.ts` (20 pairs each, 30 ms one-way latency): strict signs out every pair 0 ms and 20 ms apart with a shared token and none 150 ms apart; a per-tab copy signs out every pair 300 ms apart; read-then-update forks most simultaneous pairs; the grace window and a cross-tab lock sign out none.

## Limits

- The tabs are simulated in Node, not run in a browser, and the latency is a fixed sleep on each side of the request. Real networks vary, so the gap where collisions stop moves with them.
- The server, the tabs and Postgres share one machine. The counts depend on timing and differ by machine; the point is which cells are zero.
- Access tokens are left out: the race is all in the refresh token.
- A grace window is a trade. Inside it, a thief holding the previous token gets the live one; keep it to seconds and pair it with sender-constrained tokens where you can.

MIT licence. Questions and corrections: [open an issue](https://github.com/fullstack-school/token-rotation/issues).
