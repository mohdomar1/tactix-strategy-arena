import { tiers, rankFor } from "./ranks.js";
export { tiers, rankFor };
export type Row = Record<string, any>;
export interface Statement {
  bind(...args: any[]): Statement;
  first<T = Row>(column?: string): Promise<T | null>;
  all<T = Row>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta?: { changes?: number } }>;
}
export interface Db {
  prepare(sql: string): Statement;
  batch(stmts: Statement[]): Promise<unknown[]>;
}
export const q = (db: Db, sql: string, ...a: any[]) =>
  db.prepare(sql).bind(...a);
export const one = (db: Db, sql: string, ...a: any[]) =>
  q(db, sql, ...a).first<Row>();
export const all = async (db: Db, sql: string, ...a: any[]) =>
  (await q(db, sql, ...a).all<Row>()).results;
export const run = (db: Db, sql: string, ...a: any[]) => q(db, sql, ...a).run();
export class Failure extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function check(
  test: unknown,
  status: number,
  message: string,
): asserts test {
  if (!test) throw new Failure(status, message);
}
export const uid = () => crypto.randomUUID();
export const season = (now: number) => {
  const d = new Date(now);
  return d.getUTCFullYear() + "-Q" + (1 + Math.floor(d.getUTCMonth() / 3));
};
export const LEASE = 45_000,
  GRACE = 120_000,
  TTL = 30 * 60_000;
export const person = (r: Row, n: number) => ({
  id: r.id,
  name: r.name,
  online: n - r.seen < LEASE,
});
export const blocked = (db: Db, a: string, b: string) =>
  one(
    db,
    "SELECT 1 FROM blocks WHERE (owner=? AND target=?) OR (owner=? AND target=?)",
    a,
    b,
    b,
    a,
  );
export const friends = (db: Db, a: string, b: string) =>
  one(
    db,
    "SELECT 1 FROM friendships WHERE accepted=1 AND ((sender=? AND receiver=?) OR (sender=? AND receiver=?))",
    a,
    b,
    b,
    a,
  );
export async function profile(db: Db, principal: string, now: number) {
  let p = await one(db, "SELECT * FROM profiles WHERE principal=?", principal);
  if (!p) {
    const id = uid();
    await run(
      db,
      "INSERT INTO profiles(id,principal,name,seen) VALUES(?,?,?,?) ON CONFLICT(principal) DO NOTHING",
      id,
      principal,
      "Player " + id.slice(0, 6).toUpperCase(),
      now,
    );
    p = await one(db, "SELECT * FROM profiles WHERE principal=?", principal);
  } else if (now - p.seen > 8000)
    await run(db, "UPDATE profiles SET seen=max(seen,?) WHERE id=?", now, p.id);
  return p!;
}
export async function profileView(db: Db, p: Row, n: number) {
  const s = await one(
      db,
      "SELECT * FROM standings WHERE season=? AND player=?",
      season(n),
      p.id,
    ),
    rating = s?.rating ?? 1000;
  const achievements = [
    ...(p.wins + p.losses + p.draws ? ["Arena debut"] : []),
    ...(p.wins ? ["First victory"] : []),
    ...(p.wins >= 10 ? ["Ten victories"] : []),
    ...(p.best >= 3 ? ["Three in a row"] : []),
  ];
  return {
    ...person(p, n),
    rating,
    ...rankFor(rating),
    xp: p.xp,
    level: 1 + Math.floor(p.xp / 100),
    wins: p.wins,
    losses: p.losses,
    draws: p.draws,
    streak: p.streak,
    achievements,
    preferences: JSON.parse(p.preferences),
  };
}
