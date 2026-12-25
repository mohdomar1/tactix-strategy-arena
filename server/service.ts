import {
  newGame,
  applyAction,
  actorToAct,
  finishGame,
  type Action,
  type State,
  type Player,
} from "../shared/engine.js";
import {
  all,
  blocked,
  check,
  Failure,
  friends,
  GRACE,
  LEASE,
  one,
  person,
  profile,
  profileView,
  q,
  run,
  season,
  tiers,
  TTL,
  uid,
  type Db,
  type Row,
} from "./store.js";
import { social, rankings, search } from "./social.js";
export type { Db } from "./store.js";
const opposite = (s: Player): Player => (s === "X" ? "O" : "X");
const seat = (m: Row, id: string | null): Player | null =>
  id && id === m.x ? "X" : id && id === m.o ? "O" : null;
const load = (db: Db, id: string) =>
  one(db, "SELECT * FROM matches WHERE id=?", id);
const readState = (m: Row): State => JSON.parse(m.state);
type Details = {
  clock: Record<Player, number | null>;
  anchor: number;
  actingSince: number;
  draw: Player | null;
  offers: Record<Player, number>;
  votes: Player[];
  rematch: string | null;
  ratings: Record<Player, number>;
};
const readDetails = (m: Row): Details => JSON.parse(m.details);
function timeControl(v: unknown, ranked = false) {
  check(
    typeof v === "number" &&
      [0, 1, 3, 5, 10].includes(v) &&
      (!ranked || v !== 0),
    400,
    "Choose an available time control.",
  );
  return v;
}
function insert(
  db: Db,
  id: string,
  mode: string,
  x: string,
  o: string | null,
  minutes: number,
  n: number,
  opts: {
    code?: string;
    invitee?: string;
    rx?: number;
    ro?: number;
    guard?: string;
    args?: any[];
  } = {},
) {
  const time = minutes ? minutes * 60000 : null;
  const d: Details = {
    clock: { X: time, O: time },
    anchor: n,
    actingSince: n,
    draw: null,
    offers: { X: 0, O: 0 },
    votes: [],
    rematch: null,
    ratings: { X: opts.rx ?? 1000, O: opts.ro ?? 1000 },
  };
  return q(
    db,
    `INSERT INTO matches(id,mode,status,season,code,x,o,invitee,minutes,state,details,updated,seen_x,seen_o) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? ${opts.guard ? "WHERE " + opts.guard : ""}`,
    id,
    mode,
    o ? "active" : "waiting",
    season(n),
    opts.code ?? null,
    x,
    o,
    opts.invitee ?? null,
    minutes,
    JSON.stringify(newGame()),
    JSON.stringify(d),
    n,
    n,
    n,
    ...(opts.args ?? []),
  );
}
function clocks(m: Row, s: State, d: Details, n: number) {
  const running = m.status === "active" ? actorToAct(s) : null;
  const left = (p: Player) =>
    d.clock[p] === null
      ? null
      : Math.max(
          0,
          d.clock[p]! - (p === running ? Math.max(0, n - d.anchor) : 0),
        );
  return { X: left("X"), O: left("O"), running, asOf: n };
}
async function snap(db: Db, m: Row, viewer: string | null, n: number) {
  const s = readState(m),
    d = readDetails(m),
    you = seat(m, viewer);
  const [players, events] = await Promise.all([
    all(db, "SELECT id,name,seen FROM profiles WHERE id IN (?,?)", m.x, m.o),
    all(
      db,
      "SELECT version,actor,intent,time FROM events WHERE match_id=? AND version<=? ORDER BY version",
      m.id,
      m.version,
    ),
  ]);
  const get = (id: string | null, seen: number) => {
    const r = players.find((p) => p.id === id);
    return r ? { ...person(r, n), online: n - seen < LEASE } : null;
  };
  return {
    id: m.id,
    code: you ? m.code : null,
    mode: m.mode,
    status: m.status,
    state: s,
    version: m.version,
    you,
    players: { X: get(m.x, m.seen_x), O: get(m.o, m.seen_o) },
    minutes: m.minutes,
    clocks: clocks(m, s, d, n),
    drawOffer: d.draw,
    rematchVotes: d.votes,
    rematchId: you ? d.rematch : null,
    season: m.season,
    events: events.map((e) => ({
      ...JSON.parse(e.intent),
      version: e.version,
      actor: e.actor,
      time: e.time,
    })),
  };
}
/** One CAS and one guarded transaction cover the game, event, rewards and rematch. */
async function commit(
  db: Db,
  m: Row,
  who: Player,
  id: string,
  intent: Row,
  s: State,
  d: Details,
  n: number,
  fields: Row = {},
  presence = false,
) {
  const before = readState(m),
    old = readDetails(m),
    clock = clocks(m, before, old, n),
    nonce = uid();
  d.clock = { X: clock.X, O: clock.O };
  d.anchor = Math.max(n, old.anchor);
  const finished = m.status === "active" && s.phase === "finished";
  if (finished) {
    fields.status = "finished";
    d.draw = null;
  }
  if (
    m.status === "active" &&
    s.phase !== "finished" &&
    actorToAct(before) !== actorToAct(s)
  )
    d.actingSince = n;
  const set = {
    ...fields,
    state: JSON.stringify(s),
    details: JSON.stringify(d),
    updated: Math.max(n, m.updated),
    nonce,
  };
  const guard = "EXISTS(SELECT 1 FROM matches WHERE id=? AND nonce=?)",
    args = [m.id, nonce];
  const statements = [
    q(
      db,
      "UPDATE matches SET " +
        Object.keys(set)
          .map((k) => k + "=?")
          .join(",") +
        ",version=version+1 WHERE id=? AND version=?" +
        (presence ? " AND seen_x=? AND seen_o=?" : ""),
      ...Object.values(set),
      m.id,
      m.version,
      ...(presence ? [m.seen_x, m.seen_o] : []),
    ),
    q(
      db,
      "INSERT INTO events(match_id,version,actor,id,intent,time) SELECT id,version,?,?,?,? FROM matches WHERE id=? AND nonce=?",
      who,
      id,
      JSON.stringify(intent),
      n,
      ...args,
    ),
  ];
  if (finished && m.o) {
    const winner = s.outcome!.winner,
      score = winner === "X" ? 1 : winner === "O" ? 0 : 0.5;
    const delta = Math.round(
      32 * (score - 1 / (1 + Math.pow(10, (d.ratings.O - d.ratings.X) / 400))),
    );
    for (const side of ["X", "O"] as const) {
      const player = side === "X" ? m.x : m.o,
        win = Number(winner === side),
        loss = Number(winner !== null && winner !== side),
        draw = Number(winner === null),
        xp = win ? 25 : draw ? 15 : 10;
      statements.push(
        q(
          db,
          `UPDATE profiles SET wins=wins+?,losses=losses+?,draws=draws+?,xp=xp+?,best=max(best,CASE WHEN ?=1 THEN streak+1 ELSE 0 END),streak=CASE WHEN ?=1 THEN streak+1 ELSE 0 END WHERE id=? AND ${guard}`,
          win,
          loss,
          draw,
          xp,
          win,
          win,
          player,
          ...args,
        ),
      );
      if (m.mode === "ranked") {
        const change = side === "X" ? delta : -delta;
        statements.push(
          q(
            db,
            `INSERT INTO standings(season,player,rating,wins,losses,draws) SELECT ?,?,1000+?,?,?,? WHERE ${guard}
      ON CONFLICT(season,player) DO UPDATE SET rating=max(0,standings.rating+?),wins=standings.wins+excluded.wins,losses=standings.losses+excluded.losses,draws=standings.draws+excluded.draws`,
            m.season,
            player,
            change,
            win,
            loss,
            draw,
            ...args,
            change,
          ),
        );
      }
    }
  }
  if (d.rematch && !old.rematch)
    statements.push(
      insert(db, d.rematch, "private", m.o, m.x, m.minutes, n, { guard, args }),
    );
  await db.batch(statements);
  return (await load(db, m.id))!;
}
async function expire(db: Db, initial: Row, n: number) {
  let m = initial;
  for (let i = 0; i < 3; i++) {
    const s = readState(m),
      d = readDetails(m);
    if (m.status === "waiting" && n - m.updated >= TTL)
      return commit(db, m, "X", "system-expiry", { type: "expired" }, s, d, n, {
        status: "closed",
      });
    if (m.status !== "active") return m;
    const side = actorToAct(s),
      left = d.clock[side],
      timeout = left === null ? Infinity : d.anchor + left;
    const abandon =
        Math.max(d.actingSince, side === "X" ? m.seen_x : m.seen_o) + GRACE,
      deadline = Math.min(timeout, abandon);
    if (n < deadline) return m;
    const reason = timeout <= abandon ? "timeout" : "abandonment";
    m = await commit(
      db,
      m,
      side,
      "system-" + reason,
      { type: reason },
      finishGame(s, opposite(side), reason),
      d,
      deadline,
      {},
      reason === "abandonment",
    );
  }
  return m;
}
async function room(db: Db, p: Row, b: Row, n: number, join: boolean) {
  if (!join) {
    const minutes = timeControl(b.minutes ?? 5),
      id = uid();
    if (b.invitee !== undefined)
      check(
        typeof b.invitee === "string" &&
          (await friends(db, p.id, b.invitee)) &&
          !(await blocked(db, p.id, b.invitee)),
        403,
        "Invite an accepted friend.",
      );
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const code = Array.from(
      crypto.getRandomValues(new Uint8Array(10)),
      (v) => alphabet[v % 32],
    ).join("");
    const result = await insert(db, id, "private", p.id, null, minutes, n, {
      code,
      invitee: b.invitee,
      guard:
        "(SELECT count(*) FROM matches WHERE x=? AND status='waiting' AND updated>?)<5",
      args: [p.id, n - TTL],
    }).run();
    check(result.meta?.changes, 429, "Close an existing waiting room first.");
    return snap(db, (await load(db, id))!, p.id, n);
  }
  check(
    typeof b.code === "string" && /^[A-Z2-9]{10}$/i.test(b.code.trim()),
    400,
    "Enter a 10-character room code.",
  );
  let m = await one(
    db,
    "SELECT * FROM matches WHERE code=?",
    b.code.trim().toUpperCase(),
  );
  check(m, 404, "Room code not found.");
  m = await expire(db, m, n);
  if (seat(m, p.id)) return snap(db, m, p.id, n);
  check(m.status !== "closed", 410, "This room has closed or expired.");
  check(m.status === "waiting", 409, "This room is full.");
  check(
    (!m.invitee || m.invitee === p.id) && !(await blocked(db, m.x, p.id)),
    403,
    "Invitation unavailable.",
  );
  const nonce = uid(),
    d = readDetails(m);
  d.anchor = n;
  d.actingSince = n;
  await db.batch([
    q(
      db,
      `UPDATE matches SET o=?,status='active',details=?,updated=?,seen_x=?,seen_o=?,version=version+1,nonce=?
  WHERE id=? AND status='waiting' AND version=? AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=x AND target=?) OR (owner=? AND target=x))`,
      p.id,
      JSON.stringify(d),
      n,
      n,
      n,
      nonce,
      m.id,
      m.version,
      p.id,
      p.id,
    ),
    q(
      db,
      "INSERT INTO events SELECT id,version,'O',?,?,? FROM matches WHERE id=? AND nonce=?",
      nonce,
      JSON.stringify({ type: "join" }),
      n,
      m.id,
      nonce,
    ),
  ]);
  m = (await load(db, m.id))!;
  check(m.o === p.id, 409, "This room is no longer available.");
  return snap(db, m, p.id, n);
}

async function queue(db: Db, p: Row, n: number, method: string, b: Row = {}) {
  if (method === "DELETE")
    await run(
      db,
      "DELETE FROM queue_entries WHERE player=? AND match_id IS NULL",
      p.id,
    );
  let entry = await one(db, "SELECT * FROM queue_entries WHERE player=?", p.id);
  if (method === "POST") {
    check(
      b.mode === "ranked" || b.mode === "casual",
      400,
      "Unknown queue mode.",
    );
    const minutes = timeControl(b.minutes ?? 5, b.mode === "ranked");
    if (entry?.match_id) {
      const existing = await expire(db, (await load(db, entry.match_id))!, n);
      if (existing.status !== "active") {
        await run(
          db,
          "DELETE FROM queue_entries WHERE player=? AND match_id=?",
          p.id,
          entry.match_id,
        );
        entry = null;
      }
    }
    if (!entry?.match_id) {
      const r = await one(
        db,
        "SELECT rating FROM standings WHERE player=? AND season=?",
        p.id,
        season(n),
      );
      await run(
        db,
        `INSERT INTO queue_entries(player,mode,minutes,rating,joined,seen) VALUES(?,?,?,?,?,?) ON CONFLICT(player)
    DO UPDATE SET joined=CASE WHEN queue_entries.mode=excluded.mode AND queue_entries.minutes=excluded.minutes AND queue_entries.seen>? THEN queue_entries.joined ELSE excluded.joined END,
    mode=excluded.mode,minutes=excluded.minutes,rating=excluded.rating,seen=excluded.seen WHERE queue_entries.match_id IS NULL`,
        p.id,
        b.mode,
        minutes,
        r?.rating ?? 1000,
        n,
        n,
        n - LEASE,
      );
      entry = await one(db, "SELECT * FROM queue_entries WHERE player=?", p.id);
    }
  }
  if (!entry) return { waiting: false };
  if (!entry.match_id && n - entry.seen >= LEASE) {
    await run(
      db,
      "DELETE FROM queue_entries WHERE player=? AND seen=? AND match_id IS NULL",
      p.id,
      entry.seen,
    );
    return { waiting: false };
  }
  if (!entry.match_id) {
    if (n - entry.seen >= 8000)
      await run(
        db,
        "UPDATE queue_entries SET seen=? WHERE player=? AND match_id IS NULL",
        n,
        p.id,
      );
    const eligible = `FROM queue_entries a JOIN queue_entries b ON a.player!=b.player AND a.mode=b.mode AND a.minutes=b.minutes WHERE a.player=? AND a.mode=? AND a.minutes=?
   AND a.match_id IS NULL AND b.match_id IS NULL AND a.seen>? AND b.seen>? AND (a.mode!='ranked' OR abs(a.rating-b.rating)<=120+min(1000,(?-min(a.joined,b.joined))/1000*4))
   AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=a.player AND target=b.player) OR (owner=b.player AND target=a.player))`;
    const args = [p.id, entry.mode, entry.minutes, n - LEASE, n - LEASE, n];
    const candidate = await one(
      db,
      "SELECT b.player,b.rating " +
        eligible +
        " ORDER BY b.joined,b.player LIMIT 1",
      ...args,
    );
    if (candidate) {
      const id = uid();
      await db.batch([
        insert(db, id, entry.mode, candidate.player, p.id, entry.minutes, n, {
          rx: candidate.rating,
          ro: entry.rating,
          guard: "EXISTS(SELECT 1 " + eligible + " AND b.player=?)",
          args: [...args, candidate.player],
        }),
        q(
          db,
          "UPDATE queue_entries SET match_id=? WHERE player IN (?,?) AND EXISTS(SELECT 1 FROM matches WHERE id=?)",
          id,
          p.id,
          candidate.player,
          id,
        ),
      ]);
    }
    entry = await one(db, "SELECT * FROM queue_entries WHERE player=?", p.id);
  }
  if (!entry) return { waiting: false };
  return {
    waiting: !entry.match_id,
    mode: entry.mode,
    minutes: entry.minutes,
    ...(entry.match_id ? { matchId: entry.match_id } : {}),
  };
}
function intentOf(b: Row) {
  check(
    [
      "mark",
      "select",
      "resign",
      "draw_offer",
      "draw_decline",
      "draw_accept",
      "react",
      "rematch",
      "leave",
    ].includes(b.type),
    400,
    "Unknown game action.",
  );
  const keys = [
    "type",
    ...(["mark", "select"].includes(b.type) ? ["board"] : []),
    ...(b.type === "mark" ? ["cell"] : []),
    ...(b.type === "react" ? ["reaction"] : []),
  ];
  check(
    Object.keys(b).every((k) => [...keys, "id", "version"].includes(k)),
    400,
    "Unexpected game action field.",
  );
  check(
    typeof b.id === "string" &&
      /^[A-Za-z0-9_.-]{8,80}$/.test(b.id) &&
      !b.id.startsWith("system-"),
    400,
    "Unique action ID required.",
  );
  check(
    Number.isSafeInteger(b.version) && b.version >= 0,
    400,
    "Match version required.",
  );
  for (const key of ["board", "cell"])
    if (keys.includes(key))
      check(
        Number.isInteger(b[key]) && b[key] >= 0 && b[key] < 9,
        400,
        "Invalid " + key + " index.",
      );
  if (b.type === "react")
    check(
      ["Good luck", "Nice move", "Good game", "Well played"].includes(
        b.reaction,
      ),
      400,
      "Choose a preset reaction.",
    );
  return Object.fromEntries(keys.map((k) => [k, b[k]]));
}
async function prior(db: Db, m: Row, side: Player, id: string, intent: Row) {
  const last = await one(
    db,
    "SELECT intent FROM events WHERE match_id=? AND actor=? AND id=?",
    m.id,
    side,
    id,
  );
  if (last)
    check(
      last.intent === JSON.stringify(intent),
      409,
      "This action ID was already used for a different request.",
    );
  return !!last;
}
async function action(db: Db, m: Row, p: Row, b: Row, n: number) {
  const side = seat(m, p.id)!,
    intent = intentOf(b);
  if (await prior(db, m, side, b.id, intent))
    return snap(db, (await load(db, m.id))!, p.id, n);
  check(m.version === b.version, 409, "Match changed. Refresh the board.");
  let s = readState(m);
  const d = readDetails(m),
    fields: Row = {};
  if (b.type === "leave") {
    check(
      m.status === "waiting" && side === "X",
      409,
      "Only a waiting room can be closed.",
    );
    fields.status = "closed";
  } else if (b.type === "rematch") {
    check(
      m.status === "finished" && !d.votes.includes(side),
      409,
      "Rematch unavailable or already requested.",
    );
    check(!(await blocked(db, m.x, m.o)), 403, "Rematch unavailable.");
    d.votes.push(side);
    if (d.votes.length === 2) d.rematch = uid();
  } else {
    check(m.status === "active", 409, "This match is not active.");
    switch (b.type) {
      case "mark":
      case "select":
        try {
          s = applyAction(s, side, intent as Action);
        } catch (e) {
          throw new Failure(
            422,
            e instanceof Error ? e.message : "Illegal action.",
          );
        }
        break;
      case "resign":
        s = finishGame(s, opposite(side), "resignation");
        break;
      case "draw_offer":
        check(!d.draw, 409, "A draw offer is pending.");
        check(
          n - d.offers[side] >= 30_000,
          429,
          "Wait 30 seconds before another draw offer.",
        );
        d.draw = side;
        d.offers[side] = n;
        break;
      case "draw_accept":
      case "draw_decline":
        check(d.draw === opposite(side), 409, "No opponent draw offer.");
        d.draw = null;
        if (b.type === "draw_accept") s = finishGame(s, null, "accepted_draw");
        break;
      case "react": {
        check(!(await blocked(db, m.x, m.o)), 403, "Reactions unavailable.");
        const last = await one(
          db,
          "SELECT time FROM events WHERE match_id=? AND actor=? AND json_extract(intent,'$.type')='react' ORDER BY version DESC LIMIT 1",
          m.id,
          side,
        );
        check(
          !last || n - last.time >= 5000,
          429,
          "Wait five seconds before another reaction.",
        );
        break;
      }
    }
  }
  const updated = await commit(db, m, side, b.id, intent, s, d, n, fields);
  check(
    await prior(db, updated, side, b.id, intent),
    409,
    "Another action arrived first. Refresh the board.",
  );
  return snap(db, updated, p.id, n);
}
async function history(db: Db, p: Row, n: number) {
  const rows = await all(
    db,
    `SELECT m.*,CASE WHEN m.x=? THEN coalesce(op.name,'Waiting for opponent') ELSE host.name END AS opponent FROM matches m JOIN profiles host ON host.id=m.x LEFT JOIN profiles op ON op.id=m.o WHERE (m.x=? OR m.o=?) AND m.status!='closed' ORDER BY m.updated DESC LIMIT 100`,
    p.id,
    p.id,
    p.id,
  );
  const matches = [];
  for (const row of rows) {
    const m = await expire(db, row, n);
    if (m.status === "closed") continue;
    const outcome = readState(m).outcome,
      side = seat(m, p.id);
    matches.push({
      id: m.id,
      mode: m.mode,
      status: m.status,
      opponent: row.opponent,
      side,
      result: outcome
        ? outcome.winner === null
          ? "draw"
          : outcome.winner === side
            ? "win"
            : "loss"
        : null,
      reason: outcome?.reason ?? null,
      updatedAt: m.updated,
    });
  }
  return { matches };
}
async function body(req: Request) {
  check(
    req.headers.get("content-type")?.split(";")[0].toLowerCase() ===
      "application/json",
    415,
    "Send application/json.",
  );
  const reader = req.body?.getReader();
  check(reader, 400, "Missing body.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 8192) {
      await reader.cancel();
      throw new Failure(413, "Body too large.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of chunks) {
    bytes.set(part, offset);
    offset += part.length;
  }
  let obj: unknown;
  try {
    obj = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Failure(400, "Malformed JSON.");
  }
  check(
    obj && typeof obj === "object" && !Array.isArray(obj),
    400,
    "Send a JSON object.",
  );
  return obj as Row;
}
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
export async function handleApi(
  request: Request,
  db: Db,
  userId: string | null,
): Promise<Response> {
  try {
    const n = Date.now(),
      url = new URL(request.url),
      path = url.pathname,
      method = request.method,
      write = method !== "GET";
    check(
      ["GET", "POST", "PATCH", "DELETE"].includes(method),
      405,
      "Unsupported method.",
    );
    if (write) {
      const origin = request.headers.get("origin");
      check(
        (!origin || url.origin === origin) &&
          request.headers.get("sec-fetch-site") !== "cross-site",
        403,
        "Cross-origin writes are unavailable.",
      );
    }
    if (path === "/api/me" && !userId && method === "GET")
      return json({ profile: null, season: season(n), tiers });
    if (
      path === "/api/leaderboard" &&
      method === "GET" &&
      url.searchParams.get("friends") !== "1"
    )
      return json(await rankings(db, url, null, n));
    const watching = path.match(/^\/api\/watch\/([\w-]+)$/);
    if (watching && method === "GET") {
      const m = await one(
        db,
        "SELECT matches.* FROM matches JOIN spectator_links ON match_id=matches.id WHERE token=?",
        watching[1],
      );
      check(
        m && ["active", "finished"].includes(m.status),
        404,
        "Spectator link unavailable.",
      );
      const view = await snap(db, await expire(db, m, n), null, n);
      return json({
        state: view.state,
        status: view.status,
        version: view.version,
        clocks: view.clocks,
        names: { X: view.players.X?.name, O: view.players.O?.name },
      });
    }
    const replay = path.match(/^\/api\/replays\/([\w-]+)$/);
    if (replay && method === "GET") {
      const m = await one(
        db,
        "SELECT * FROM matches WHERE share=? AND status='finished'",
        replay[1],
      );
      check(m, 404, "Replay unavailable.");
      return json(await snap(db, m, null, n));
    }
    check(userId, 401, "Sign in for online play.");
    const p = await profile(db, userId, n);
    if (write) {
      const bucket = Math.floor(n / 60000);
      const result = await run(
        db,
        "UPDATE profiles SET used=CASE WHEN window=? THEN used+1 ELSE 1 END,window=? WHERE id=? AND (window!=? OR used<100)",
        bucket,
        bucket,
        p.id,
        bucket,
      );
      check(
        result.meta?.changes,
        429,
        "Too many requests. Try again in one minute.",
      );
    }
    if (path === "/api/me" && method === "GET")
      return json({
        profile: await profileView(db, p, n),
        season: season(n),
        tiers,
      });
    if (path === "/api/me" && method === "PATCH") {
      const b = await body(request);
      check(
        Object.keys(b).length &&
          Object.keys(b).every((k) => ["name", "preferences"].includes(k)),
        400,
        "Unknown profile field.",
      );
      const stmts = [];
      if (b.name !== undefined) {
        check(
          typeof b.name === "string" &&
            b.name.trim().length >= 2 &&
            b.name.trim().length <= 28 &&
            !/[\x00-\x1f\x7f]/.test(b.name),
          400,
          "Name must be 2 to 28 characters.",
        );
        stmts.push(
          q(db, "UPDATE profiles SET name=? WHERE id=?", b.name.trim(), p.id),
        );
      }
      if (b.preferences !== undefined) {
        const v = b.preferences;
        check(
          v &&
            typeof v === "object" &&
            !Array.isArray(v) &&
            Object.keys(v).length <= 20 &&
            Object.entries(v).every(
              ([k, val]) =>
                /^[a-z][a-z0-9_]{0,31}$/i.test(k) &&
                !["prototype", "constructor", "__proto__"].includes(k) &&
                (typeof val === "boolean" ||
                  typeof val === "number" ||
                  (typeof val === "string" && val.length < 50)),
            ),
          400,
          "Invalid preferences.",
        );
        stmts.push(
          q(
            db,
            "UPDATE profiles SET preferences=json_patch(preferences,?) WHERE id=?",
            JSON.stringify(v),
            p.id,
          ),
        );
      }
      await db.batch(stmts);
      return json({
        profile: await profileView(
          db,
          (await one(db, "SELECT * FROM profiles WHERE id=?", p.id))!,
          n,
        ),
        season: season(n),
        tiers,
      });
    }
    if (path === "/api/history" && method === "GET")
      return json(await history(db, p, n));
    if (path === "/api/leaderboard" && method === "GET")
      return json(await rankings(db, url, p, n));
    if (path === "/api/friends" && ["GET", "POST"].includes(method))
      return json(await social(db, p, write ? await body(request) : null, n));
    if (path === "/api/players" && method === "GET")
      return json(await search(db, p, url.searchParams.get("q") ?? "", n));
    if (path === "/api/training" && ["POST", "GET"].includes(method)) {
      const expectedUser = request.headers.get(
        "X-Training-User",
      );

      if (expectedUser !== null) {
        check(
          expectedUser === encodeURIComponent(userId),
          409,
          "Training account has changed.",
        );
      }

      if (write) {
        const b = await body(request);
        check(
          typeof b.id === "string" &&
            /^[a-z0-9][a-z0-9:_\.\-]{0,79}$/i.test(b.id),
          400,
          "Invalid training item.",
        );
        await run(
          db,
          "INSERT OR IGNORE INTO training_progress SELECT ?,? WHERE (SELECT count(*) FROM training_progress WHERE player=?)<10000",
          p.id,
          b.id,
          p.id,
        );
      }
      return json({
        completed: (
          await all(
            db,
            "SELECT item FROM training_progress WHERE player=? ORDER BY item",
            p.id,
          )
        ).map((r) => r.item),
      });
    }
    if (["/api/rooms", "/api/rooms/join"].includes(path) && method === "POST")
      return json(
        await room(db, p, await body(request), n, path.endsWith("join")),
        path.endsWith("join") ? 200 : 201,
      );
    if (path === "/api/queue" && ["GET", "POST", "DELETE"].includes(method))
      return json(
        await queue(
          db,
          p,
          n,
          method,
          method === "POST" ? await body(request) : {},
        ),
      );
    const match = path.match(
      /^\/api\/matches\/([\w-]+)(?:\/(actions|share|spectators))?$/,
    );
    if (match) {
      let m = await load(db, match[1]);
      check(m && seat(m, p.id), 404, "Match unavailable to this account.");
      m = await expire(db, m, n);
      const col = seat(m, p.id) === "X" ? "seen_x" : "seen_o";
      if (
        (m.status === "active" || m.status === "waiting") &&
        n - m[col] >= 8000
      ) {
        await run(
          db,
          "UPDATE matches SET " + col + "=max(" + col + ",?) WHERE id=?",
          n,
          m.id,
        );
        m = { ...m, [col]: n };
      }
      if (method === "GET" && !match[2])
        return json(await snap(db, m, p.id, n));
      if (method === "POST" && match[2] === "actions")
        return json(await action(db, m, p, await body(request), n));
      if (match[2] === "spectators") {
        if (method === "DELETE") {
          await run(db, "DELETE FROM spectator_links WHERE match_id=?", m.id);
          return json({ enabled: false });
        }
        check(
          m.status === "active",
          409,
          "Spectating is available during active matches.",
        );
        if (method === "POST") {
          await run(
            db,
            "INSERT OR IGNORE INTO spectator_links(match_id,token) VALUES(?,?)",
            m.id,
            uid(),
          );
          return json({
            token: (await one(
              db,
              "SELECT token FROM spectator_links WHERE match_id=?",
              m.id,
            ))!.token,
          });
        }
      }
      if (method === "POST" && match[2] === "share") {
        check(
          m.status === "finished",
          409,
          "Finish this match before sharing.",
        );
        await run(
          db,
          "UPDATE matches SET share=coalesce(share,?) WHERE id=?",
          uid(),
          m.id,
        );
        return json({ token: (await load(db, m.id))!.share });
      }
    }
    return json({ error: "Route unavailable." }, 404);
  } catch (e) {
    if (e instanceof Failure) return json({ error: e.message }, e.status);
    console.error(
      "TACTIX request failed",
      e instanceof Error ? e.name : "Error",
    );
    return json({ error: "Server request could not be completed." }, 500);
  }
}
