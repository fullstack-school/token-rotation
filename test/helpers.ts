import { connect } from '../src/db.ts';
import type { Postgres } from '../src/postgres.ts';
import { type AppOptions, startServer } from '../src/server.ts';

let n = 0;

/** A fresh database and a server on it, closed by the returned stop(). */
export async function serve(postgres: Postgres, options: Omit<AppOptions, 'db'>) {
  const db = connect(await postgres.createDatabase(`t${++n}`));
  const server = await startServer({ ...options, db });
  return {
    db,
    url: server.url,
    async stop() {
      await server.close();
      await db.end();
    },
  };
}

export async function refresh(url: string, token: string) {
  const res = await fetch(`${url}/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refresh: token }),
  });
  return { status: res.status, json: await res.json() };
}

export async function logout(url: string, token: string) {
  await fetch(`${url}/logout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refresh: token }),
  });
}
