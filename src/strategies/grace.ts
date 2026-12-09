import { inTransaction } from '../db.ts';
import { hashToken, successorOf } from '../tokens.ts';
import { revokeFamily, type Strategy } from './types.ts';

export type GraceOptions = { graceMs: number; key: string };

/**
 * The strict claim, plus a grace window: a token used less than graceMs ago, whose successor is still the
 * family's live token, gets that same successor back instead of revoking the family.
 */
export function grace({ graceMs, key }: GraceOptions): Strategy {
  return (db, presented) =>
    inTransaction(db, async (tx) => {
      const hash = hashToken(presented);
      const next = successorOf(presented, key);
      const claimed = await tx.query(
        `update refresh_tokens t set used_at = clock_timestamp()
           from families f
          where t.hash = $1 and t.used_at is null
            and f.id = t.family_id and f.revoked_at is null
          returning t.family_id`,
        [hash],
      );
      if (claimed.rowCount === 1) {
        await tx.query(
          'insert into refresh_tokens (hash, family_id, parent_hash) values ($1, $2, $3)',
          [hashToken(next), claimed.rows[0].family_id, hash],
        );
        return { ok: true, refresh: next, status: 'rotated' };
      }

      // #region graceWindow
      const { rows } = await tx.query(
        `select t.family_id, f.revoked_at,
                clock_timestamp() - t.used_at < make_interval(secs => $2::float8 / 1000) as in_window,
                s.used_at is null as successor_live
           from refresh_tokens t
           join families f on f.id = t.family_id
           left join refresh_tokens s on s.hash = $3 and s.parent_hash = t.hash
          where t.hash = $1`,
        [hash, graceMs, hashToken(next)],
      );
      const token = rows[0];
      if (!token) return { ok: false, reason: 'unknown' };
      if (token.revoked_at) return { ok: false, reason: 'revoked' }; // logout closes the window
      if (token.in_window && token.successor_live) {
        return { ok: true, refresh: next, status: 'grace' }; // the same successor, no new token
      }
      await revokeFamily(tx, token.family_id, 'reuse');
      return { ok: false, reason: 'reuse_detected' };
      // #endregion graceWindow
    });
}
