import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { type Postgres, startPostgres } from '../src/postgres.ts';

let postgres: Postgres;
before(async () => {
  postgres = await startPostgres();
});
after(async () => {
  await postgres.stop();
});

test('embedded Postgres starts, creates a database and runs the schema', async () => {
  const url = await postgres.createDatabase('smoke');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const { rows } = await client.query('select count(*)::int as n from refresh_tokens');
  await client.end();
  assert.equal(rows[0].n, 0);
  assert.match(await postgres.version(), /^18\./);
});
