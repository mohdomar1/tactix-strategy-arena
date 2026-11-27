import {
  all,
  blocked,
  check,
  one,
  person,
  q,
  run,
  season,
  rankFor,
  tiers,
  TTL,
  uid,
  type Db,
  type Row,
} from "./store.js";
export async function social(db: Db, p: Row, b: Row | null, n: number) {
  if (b) {
    const id = b.id;
    check(
      typeof id === "string" &&
        id !== p.id &&
        (await one(db, "SELECT 1 FROM profiles WHERE id=?", id)),
      404,
      "Player unavailable.",
    );
    switch (b.action) {
      case "block":
        await db.batch([
          q(db, "INSERT OR IGNORE INTO blocks VALUES(?,?)", p.id, id),
          q(
            db,
            "DELETE FROM friendships WHERE (sender=? AND receiver=?) OR (sender=? AND receiver=?)",
            p.id,
            id,
            id,
            p.id,
          ),
        ]);
        break;
      case "unblock":
        await run(
          db,
          "DELETE FROM blocks WHERE owner=? AND target=?",
          p.id,
          id,
        );
        break;
      case "request":
        check(!(await blocked(db, p.id, id)), 403, "Request unavailable.");
        await run(
          db,
          `INSERT OR IGNORE INTO friendships(sender,receiver) SELECT ?,? WHERE NOT EXISTS (SELECT 1 FROM friendships WHERE sender=? AND receiver=?)
      AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=? AND target=?) OR (owner=? AND target=?))`,
          p.id,
          id,
          id,
          p.id,
          p.id,
          id,
          id,
          p.id,
        );
        break;
      case "accept":
        check(
          (
            await run(
              db,
              "UPDATE friendships SET accepted=1 WHERE sender=? AND receiver=?",
              id,
              p.id,
            )
          ).meta?.changes,
          409,
          "No incoming friend request.",
        );
        break;
      case "decline":
        await run(
          db,
          "DELETE FROM friendships WHERE sender=? AND receiver=? AND accepted=0",
          id,
          p.id,
        );
        break;
      case "remove":
        await run(
          db,
          "DELETE FROM friendships WHERE (sender=? AND receiver=?) OR (sender=? AND receiver=?)",
          p.id,
          id,
          id,
          p.id,
        );
        break;
      case "report": {
        check(
          typeof b.reason === "string" &&
            b.reason.trim().length >= 3 &&
            b.reason.trim().length <= 500,
          400,
          "Enter 3 to 500 characters for the report.",
        );
        const result = await run(
          db,
          "INSERT INTO reports SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM reports WHERE reporter=? AND target=? AND created>?)",
          uid(),
          p.id,
          id,
          b.reason.trim(),
          n,
          p.id,
          id,
          n - 3600000,
        );
        check(
          result.meta?.changes,
          429,
          "A report was already received this hour.",
        );
        break;
      }
      default:
        check(false, 400, "Unknown social action.");
    }
  }
  const rows = await all(
    db,
    `SELECT p.*,f.sender,f.accepted FROM friendships f JOIN profiles p ON p.id=CASE WHEN f.sender=? THEN f.receiver ELSE f.sender END WHERE f.sender=? OR f.receiver=? ORDER BY p.name`,
    p.id,
    p.id,
    p.id,
  );
  return {
    friends: rows.filter((r) => r.accepted).map((r) => person(r, n)),
    incoming: rows
      .filter((r) => !r.accepted && r.sender !== p.id)
      .map((r) => person(r, n)),
    outgoing: rows
      .filter((r) => !r.accepted && r.sender === p.id)
      .map((r) => person(r, n)),
    blocked: (
      await all(
        db,
        "SELECT p.* FROM profiles p JOIN blocks b ON b.target=p.id WHERE b.owner=?",
        p.id,
      )
    ).map((r) => person(r, n)),
    invites: await all(
      db,
      `SELECT m.id,m.code,p.name FROM matches m JOIN profiles p ON p.id=m.x WHERE m.status='waiting' AND m.invitee=? AND m.updated>? AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=m.x AND target=m.invitee) OR (owner=m.invitee AND target=m.x)) ORDER BY m.updated DESC`,
      p.id,
      n - TTL,
    ),
  };
}
export async function search(db: Db, p: Row, term: string, n: number) {
  if (term.trim().length < 2) return { players: [] };
  const rows = await all(
    db,
    `SELECT * FROM profiles p WHERE id!=? AND (instr(lower(name),lower(?))>0 OR id=?) AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=? AND target=p.id) OR (owner=p.id AND target=?)) ORDER BY name LIMIT 30`,
    p.id,
    term.slice(0, 40),
    term,
    p.id,
    p.id,
  );
  return { players: rows.map((r) => person(r, n)) };
}
export async function rankings(db: Db, url: URL, p: Row | null, n: number) {
  const s = url.searchParams.get("season") ?? season(n),
    only = url.searchParams.get("friends") === "1";
  check(/^\d{4}-Q[1-4]$/.test(s), 400, "Invalid season.");
  check(!only || p, 401, "Sign in for friends rankings.");
  const clause = only
    ? "AND (p.id=? OR EXISTS(SELECT 1 FROM friendships f WHERE f.accepted=1 AND ((f.sender=? AND f.receiver=p.id) OR (f.receiver=? AND f.sender=p.id))))"
    : "";
  const rows = await all(
    db,
    `SELECT p.name,p.id,s.rating,s.wins,s.losses,s.draws FROM standings s JOIN profiles p ON p.id=s.player WHERE s.season=? ${clause} ORDER BY s.rating DESC,s.wins DESC,p.name,p.id LIMIT 100`,
    s,
    ...(only ? [p!.id, p!.id, p!.id] : []),
  );
  return {
    season: s,
    tiers,
    players: rows.map((r, i) => ({ ...r, rank: i + 1, ...rankFor(r.rating) })),
  };
}
