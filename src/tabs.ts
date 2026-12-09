import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Two browser tabs signed in as one user, simulated over real HTTP.
 *
 * - `shared`: the refresh token lives in one place every tab reads at send time (an HttpOnly cookie, or
 *   localStorage read just before the call). Tabs collide only while a refresh is in flight.
 * - `per-tab`: each tab copied the token into memory when it loaded and refreshes with its own copy, the way an
 *   SDK that keeps the session in a JavaScript variable does. Every tab after the first sends a used token.
 */
export type TokenStore = 'shared' | 'per-tab';

export type PairOptions = {
  baseUrl: string;
  store: TokenStore;
  gapMs: number; // tab 2 starts its refresh this long after tab 1
  latencyMs?: number; // one-way network delay, added before the request and after the response
  lock?: boolean; // a cross-tab lock around the refresh, standing in for navigator.locks
};

export type PairOutcome = {
  statuses: number[];
  errors: string[];
  tokens: string[];
  family: string;
};

async function post(baseUrl: string, path: string, body: unknown, latencyMs: number) {
  if (latencyMs) await sleep(latencyMs);
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = res.status === 204 ? null : await res.json();
  if (latencyMs) await sleep(latencyMs);
  return { status: res.status, json };
}

/** A promise chain per browser: one holder at a time, like navigator.locks.request with an exclusive lock. */
function makeLock() {
  let tail = Promise.resolve();
  return async <T>(fn: () => Promise<T>) => {
    const run = tail.then(fn);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

export async function login(baseUrl: string, user: string) {
  const { json } = await post(baseUrl, '/login', { user }, 0);
  return json as { refresh: string; family: string };
}

export async function twoTabRefresh(options: PairOptions, user: string): Promise<PairOutcome> {
  const { baseUrl, store, gapMs, latencyMs = 0, lock = false } = options;
  const session = await login(baseUrl, user);
  const browser = { refresh: session.refresh }; // the cookie jar or localStorage
  const copies = [session.refresh, session.refresh]; // each tab's own in-memory copy
  const withLock = makeLock();
  const statuses: number[] = [];
  const errors: string[] = [];

  // #region tab
  async function tab(i: number) {
    const expired = store === 'shared' ? browser.refresh : copies[i];
    const doRefresh = async () => {
      // With a lock, a tab that waited checks whether another tab already rotated the token.
      if (lock && browser.refresh !== expired) {
        copies[i] = browser.refresh;
        return 200;
      }
      const sent = store === 'shared' ? browser.refresh : copies[i];
      const { status, json } = await post(baseUrl, '/refresh', { refresh: sent }, latencyMs);
      if (status === 200) {
        browser.refresh = json.refresh;
        copies[i] = json.refresh;
      } else errors.push(json.error);
      return status;
    };
    statuses[i] = lock ? await withLock(doRefresh) : await doRefresh();
  }
  // #endregion tab

  await Promise.all([tab(0), sleep(gapMs).then(() => tab(1))]);
  return { statuses, errors, tokens: copies, family: session.family };
}
