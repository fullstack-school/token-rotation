import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { type Postgres, startPostgres } from '../src/postgres.ts';
import { stolenReplay } from '../src/stolen.ts';
import { login } from '../src/tabs.ts';
import { logout, refresh, serve } from './helpers.ts';

let postgres: Postgres;
before(async () => {
  postgres = await startPostgres();
});
after(async () => {
  await postgres.stop();
});

describe('strict rotation (RFC 9700 reuse detection)', () => {
  test('a used token presented again revokes the family, including the newest token', async (t) => {
    const app = await serve(postgres, { strategy: 'strict' });
    t.after(app.stop);
    const { refresh: first } = await login(app.url, 'u');
    const rotated = await refresh(app.url, first);
    assert.equal(rotated.status, 200);

    const replay = await refresh(app.url, first);
    assert.deepEqual(replay, { status: 401, json: { error: 'reuse_detected' } });
    assert.deepEqual(await refresh(app.url, rotated.json.refresh), {
      status: 401,
      json: { error: 'revoked' },
    });
  });

  test('an unknown token is refused without touching any family', async (t) => {
    const app = await serve(postgres, { strategy: 'strict' });
    t.after(app.stop);
    assert.deepEqual(await refresh(app.url, 'not-a-token'), {
      status: 401,
      json: { error: 'unknown' },
    });
  });
});

describe('grace window', () => {
  test('inside the window, the old token gets the same successor and nothing is revoked', async (t) => {
    const app = await serve(postgres, { strategy: 'grace', graceMs: 1000 });
    t.after(app.stop);
    const { refresh: first } = await login(app.url, 'u');
    const tab1 = await refresh(app.url, first);
    const tab2 = await refresh(app.url, first);
    assert.deepEqual(tab2, { status: 200, json: { refresh: tab1.json.refresh, status: 'grace' } });
    assert.equal((await refresh(app.url, tab1.json.refresh)).status, 200);
  });

  test('after the window, a replay is reuse and revokes the family', async (t) => {
    const app = await serve(postgres, { strategy: 'grace', graceMs: 300 });
    t.after(app.stop);
    const { refresh: first } = await login(app.url, 'u');
    const tab1 = await refresh(app.url, first);
    await sleep(400);
    assert.deepEqual(await refresh(app.url, first), {
      status: 401,
      json: { error: 'reuse_detected' },
    });
    assert.equal((await refresh(app.url, tab1.json.refresh)).status, 401);
  });

  test('only the newest parent is forgiven: a grandparent inside the window is reuse', async (t) => {
    const app = await serve(postgres, { strategy: 'grace', graceMs: 1000 });
    t.after(app.stop);
    const { refresh: first } = await login(app.url, 'u');
    const second = await refresh(app.url, first);
    await refresh(app.url, second.json.refresh); // rotated again: first's successor is used now
    assert.deepEqual(await refresh(app.url, first), {
      status: 401,
      json: { error: 'reuse_detected' },
    });
  });

  test('logout closes the window: the old token is refused at once', async (t) => {
    const app = await serve(postgres, { strategy: 'grace', graceMs: 10_000 });
    t.after(app.stop);
    const { refresh: first } = await login(app.url, 'u');
    const tab1 = await refresh(app.url, first);
    await logout(app.url, tab1.json.refresh);
    assert.deepEqual(await refresh(app.url, first), { status: 401, json: { error: 'revoked' } });
  });

  test("the window's price: a stolen token replayed inside it gets the user's live token", async (t) => {
    const app = await serve(postgres, { strategy: 'grace', graceMs: 1000 });
    t.after(app.stop);
    assert.deepEqual(await stolenReplay(app.url, 200), {
      status: 200,
      error: undefined,
      thiefGotUsersToken: true,
      familyRevoked: false,
    });
    assert.deepEqual(await stolenReplay(app.url, 1300), {
      status: 401,
      error: 'reuse_detected',
      thiefGotUsersToken: false,
      familyRevoked: true,
    });
  });
});
