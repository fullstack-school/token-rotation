import { inTransaction } from '../db.ts';
import { hashToken, newToken } from '../tokens.ts';
import { revokeFamily, type Strategy } from './types.ts';

/**
 * RFC 9700 rotation done right on the database side: one conditional UPDATE claims the token, so exactly one
 * request wins. Every other request for the same token is reuse, and reuse revokes the family.
 */
// #region strict
export const strict: Strategy = (db, presented) =>
  inTransaction(db, async (tx) => {
    const hash = hashToken(presented);
    const claimed = await tx.query(
      `update refresh_tokens t set used_at = clock_timestamp()
         from families f
        where t.hash = $1 and t.used_at is null
          and f.id = t.family_id and f.revoked_at is null
        returning t.family_id`,
      [hash],
    );
    if (claimed.rowCount === 1) {
      const next = newToken();
      await tx.query(
        'insert into refresh_tokens (hash, family_id, parent_hash) values ($1, $2, $3)',
        [hashToken(next), claimed.rows[0].family_id, hash],
      );
      return { ok: true, refresh: next, status: 'rotated' };
    }

    // Lost the claim: the token is unknown, its family is revoked, or it was used already.
    const { rows } = await tx.query(
      `select t.family_id, f.revoked_at from refresh_tokens t
         join families f on f.id = t.family_id where t.hash = $1`,
      [hash],
    );
    if (!rows[0]) return { ok: false, reason: 'unknown' };
    if (rows[0].revoked_at) return { ok: false, reason: 'revoked' };
    await revokeFamily(tx, rows[0].family_id, 'reuse');
    return { ok: false, reason: 'reuse_detected' };
  });
// #endregion strict
