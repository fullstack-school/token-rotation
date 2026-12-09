import { setTimeout as sleep } from 'node:timers/promises';
import { login } from './tabs.ts';

async function refresh(baseUrl: string, token: string) {
  const res = await fetch(`${baseUrl}/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refresh: token }),
  });
  return { status: res.status, json: await res.json() };
}

/**
 * A thief copied the user's refresh token. The user's tab refreshes first; the thief replays the old token
 * afterMs later. Inside the grace window the server can't tell the thief from a slow second tab.
 */
// #region stolenReplay
export async function stolenReplay(baseUrl: string, afterMs: number) {
  const { refresh: stolen } = await login(baseUrl, 'victim');
  const user = await refresh(baseUrl, stolen); // the real tab rotates first
  await sleep(afterMs);
  const thief = await refresh(baseUrl, stolen);
  const userNext = await refresh(baseUrl, user.json.refresh); // can the user still refresh?
  return {
    status: thief.status,
    error: thief.json.error as string | undefined,
    thiefGotUsersToken: thief.status === 200 && thief.json.refresh === user.json.refresh,
    familyRevoked: userNext.status === 401,
  };
}
// #endregion stolenReplay
