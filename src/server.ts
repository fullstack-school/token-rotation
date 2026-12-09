import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Db } from './db.ts';
import { grace } from './strategies/grace.ts';
import { readThenUpdate } from './strategies/read-then-update.ts';
import { strict } from './strategies/strict.ts';
import { revokeFamily, type Strategy } from './strategies/types.ts';
import { hashToken, newToken } from './tokens.ts';

export type StrategyName = 'read-then-update' | 'strict' | 'grace';
export const STRATEGIES: StrategyName[] = ['read-then-update', 'strict', 'grace'];

export type AppOptions = { db: Db; strategy: StrategyName; graceMs?: number; key?: string };

export function pickStrategy({ strategy, graceMs = 10_000, key = 'dev-only-key' }: AppOptions) {
  const byName: Record<StrategyName, Strategy> = {
    'read-then-update': readThenUpdate,
    strict,
    grace: grace({ graceMs, key }),
  };
  return byName[strategy];
}

async function readJson(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

/**
 * POST /login {user}, POST /refresh {refresh}, POST /logout {refresh}. The refresh token travels in the body to
 * keep the simulated tabs simple; in a browser it would be an HttpOnly cookie.
 */
export async function startServer(options: AppOptions) {
  const { db } = options;
  const refresh = pickStrategy(options);
  const server = createServer(async (req, res) => {
    try {
      const body = await readJson(req);
      if (req.method === 'POST' && req.url === '/login') {
        const { rows } = await db.query('insert into families (user_id) values ($1) returning id', [
          body.user,
        ]);
        const token = newToken();
        await db.query('insert into refresh_tokens (hash, family_id) values ($1, $2)', [
          hashToken(token),
          rows[0].id,
        ]);
        return send(res, 200, { refresh: token, family: rows[0].id });
      }
      if (req.method === 'POST' && req.url === '/refresh') {
        const result = await refresh(db, String(body.refresh));
        if (!result.ok) return send(res, 401, { error: result.reason });
        return send(res, 200, { refresh: result.refresh, status: result.status });
      }
      if (req.method === 'POST' && req.url === '/logout') {
        // #region logout
        const { rows } = await db.query('select family_id from refresh_tokens where hash = $1', [
          hashToken(String(body.refresh)),
        ]);
        if (rows[0]) await revokeFamily(db, rows[0].family_id, 'logout');
        // #endregion logout
        return send(res, 204, null);
      }
      send(res, 404, { error: 'not_found' });
    } catch (err) {
      send(res, 500, { error: String(err) });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
