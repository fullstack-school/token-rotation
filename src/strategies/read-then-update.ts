import { hashToken, newToken } from '../tokens.ts';
import { revokeFamily, type Strategy } from './types.ts';

/**
 * The consume most tutorials write: look the token up, check it, insert a successor, then mark the old one used.
 * Nothing stops two requests from passing the check together.
 */
// #region readThenUpdate
export const readThenUpdate: Strategy = async (db, presented) => {
  const hash = hashToken(presented);
  const { rows } = await db.query(
    `select t.family_id, t.used_at, f.revoked_at
       from refresh_tokens t join families f on f.id = t.family_id
      where t.hash = $1`,
    [hash],
  );
  const token = rows[0];
  if (!token) return { ok: false, reason: 'unknown' };
  if (token.revoked_at) return { ok: false, reason: 'revoked' };
  if (token.used_at) {
    await revokeFamily(db, token.family_id, 'reuse');
    return { ok: false, reason: 'reuse_detected' };
  }

  const next = newToken();
  await db.query('insert into refresh_tokens (hash, family_id, parent_hash) values ($1, $2, $3)', [
    hashToken(next),
    token.family_id,
    hash,
  ]);
  await db.query('update refresh_tokens set used_at = clock_timestamp() where hash = $1', [hash]);
  return { ok: true, refresh: next, status: 'rotated' };
};
// #endregion readThenUpdate
