import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { SCHEMA } from './db.ts';

/**
 * A real Postgres server for the tests and the measure script, from the embedded-postgres package: no Docker,
 * the same binaries on a laptop and in CI. Each run gets its own database.
 */
export async function startPostgres() {
  const dir = await mkdtemp(join(tmpdir(), 'token-rotation-pg-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = new EmbeddedPostgres({
    databaseDir: join(dir, 'data'),
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: false,
    onLog: () => {},
    onError: () => {},
  });
  await server.initialise();
  await server.start();
  const url = (db: string) => `postgres://postgres:postgres@127.0.0.1:${port}/${db}`;

  return {
    async createDatabase(name: string) {
      const admin = new pg.Client({ connectionString: url('postgres') });
      await admin.connect();
      await admin.query(`drop database if exists "${name}"`);
      await admin.query(`create database "${name}"`);
      await admin.end();
      const client = new pg.Client({ connectionString: url(name) });
      await client.connect();
      await client.query(SCHEMA);
      await client.end();
      return url(name);
    },
    async version() {
      const client = new pg.Client({ connectionString: url('postgres') });
      await client.connect();
      const { rows } = await client.query('show server_version');
      await client.end();
      return rows[0].server_version as string;
    },
    async stop() {
      await server.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export type Postgres = Awaited<ReturnType<typeof startPostgres>>;
