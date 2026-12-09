import type { Db } from './db.ts';
import type { PairOutcome } from './tabs.ts';

export type Verdict = 'signed-in' | 'signed-out' | 'forked';

/**
 * signed-out: a tab got a 401 or the family was revoked, so every tab is back at the sign-in page.
 * forked: nobody was signed out, but the family now has two live refresh tokens: reuse detection can no longer
 * tell the tabs from a thief, because neither ever presents a used token.
 */
export async function verdict(db: Db, pair: PairOutcome): Promise<Verdict> {
  const { rows } = await db.query(
    `select f.revoked_at is not null as revoked,
            (select count(*)::int from refresh_tokens t where t.family_id = f.id and t.used_at is null) as live
       from families f where f.id = $1`,
    [pair.family],
  );
  if (rows[0].revoked || pair.statuses.some((s) => s !== 200)) return 'signed-out';
  if (rows[0].live > 1) return 'forked';
  return 'signed-in';
}
