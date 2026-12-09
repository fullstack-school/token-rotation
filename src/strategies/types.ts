import type { Db } from '../db.ts';

export type RefreshResult =
  | { ok: true; refresh: string; status: 'rotated' | 'grace' }
  | { ok: false; reason: 'unknown' | 'revoked' | 'reuse_detected' };

export type Strategy = (db: Db, presented: string) => Promise<RefreshResult>;

export async function revokeFamily(db: Pick<Db, 'query'>, familyId: string, reason: string) {
  await db.query(
    'update families set revoked_at = clock_timestamp(), revoked_reason = $2 where id = $1 and revoked_at is null',
    [familyId, reason],
  );
}
