import pg from 'pg';

export type Db = pg.Pool;

export const SCHEMA = `
create table if not exists families (
  id bigserial primary key,
  user_id text not null,
  revoked_at timestamptz,
  revoked_reason text
);
create table if not exists refresh_tokens (
  hash text primary key,
  family_id bigint not null references families (id),
  parent_hash text,
  issued_at timestamptz not null default clock_timestamp(),
  used_at timestamptz
);
create index if not exists refresh_tokens_family on refresh_tokens (family_id);
`;

export function connect(url: string): Db {
  return new pg.Pool({ connectionString: url, max: 10 });
}

/** Runs fn inside one transaction on one connection: commit on return, rollback on throw. */
export async function inTransaction<T>(db: Db, fn: (client: pg.PoolClient) => Promise<T>) {
  const client = await db.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}
