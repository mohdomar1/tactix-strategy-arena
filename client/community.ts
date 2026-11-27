/** Account, lobby and competition screens. The server owns all online records. */
export type CommunityContext = {
  go: (section: string) => void;
  startLocal: (mode: "local" | "ai", level: number, minutes: number) => void;
  signedOut: () => void;
  openOnline: (snapshot: any) => void;
  openReplay: (record: any) => void;
  notify: (message: string) => void;
  icon: (name: string, size?: number) => string;
};
type Person = { id: string; name: string; online?: boolean };
type Friends = {
  friends: Person[];
  blocked: Person[];
  incoming: Person[];
  outgoing: Person[];
  invites: { code: string; name: string }[];
};
type Profile = Person & {
  tier: string;
  division: string;
  rating: number;
  wins: number;
  losses: number;
  draws: number;
  streak: number;
  level: number;
  xp: number;
  achievements: string[];
};
type Tier = { name: string; min: number };
type Standing = Person & {
  rank: number;
  rating: number;
  tier: string;
  division: string;
};
type Match = {
  id: string;
  status: string;
  minutes: number;
  code: string | null;
  version: number;
  players: { X: Person; O: Person | null };
};
type Queue = {
  waiting: boolean;
  mode?: string;
  minutes?: number;
  matchId?: string;
};
type Summary = {
  id: string;
  opponent: string;
  mode: string;
  status: string;
  result: string | null;
  reason: string;
  updatedAt: number;
};
type Offline = {
  id: string;
  title: string;
  mode: string;
  result: unknown;
  updatedAt: number;
};
type Identity = { provider: "sites" | "local"; userId: string | null };

const esc = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
const human = (str: unknown) =>
  typeof str === "string"
    ? str.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase())
    : "";
const detail = (e: unknown) =>
  e instanceof Error ? e.message : "The request could not be completed.";
const minutesText = (n: number) => (n ? n + " min per player" : "Unlimited");
const day = (stamp: number) =>
  Number.isNaN(new Date(stamp).valueOf())
    ? ""
    : new Date(stamp).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
const field = (name: string, input: string) =>
  `<label class="tx-field">${esc(name)}${input}</label>`;
const button = (name: string, act: string, id = "", primary = false) =>
  `<button type="button" data-act="${esc(act)}" data-id="${esc(id)}" class="tx-btn ${primary ? "tx-primary" : ""}">${esc(name)}</button>`;
const submit = (name: string) =>
  `<button type="submit" class="tx-btn tx-primary">${esc(name)}</button>`;
const nav = (name: string, page: string, primary = false) =>
  button(name, "go:" + page, "", primary);
const clock = (selected: number, unlimited = true) =>
  field(
    "Time control",
    `<select name="minutes">${(unlimited ? [0, 1, 3, 5, 10] : [1, 3, 5, 10]).map((n) => `<option value="${n}" ${selected === n ? "selected" : ""}>${minutesText(n)}</option>`).join("")}</select>`,
  );
const actions = (...items: string[]) =>
  '<div class="tx-actions">' + items.join("") + "</div>";
const form = (key: string, content: string) =>
  `<form class="tx-form" data-form="${key}">${content}</form>`;
const row = (name: string, meta: string, controls = "") =>
  `<li><div><strong>${esc(name)}</strong><small>${esc(meta)}</small></div>${controls ? actions(controls) : ""}</li>`;
const list = (items: string[], empty: string) =>
  items.length
    ? '<ul class="tx-list">' + items.join("") + "</ul>"
    : `<p class="tx-empty">${esc(empty)}</p>`;
const metric = (name: string, value: unknown) =>
  `<div><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`;
const layout = (...items: string[]) =>
  '<div class="tx-layout">' + items.join("") + "</div>";
function session(key: string, value?: string | null) {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else if (value !== undefined) sessionStorage.setItem(key, value);
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function archive(): Offline[] {
  try {
    const data = JSON.parse(localStorage.getItem("tactix.archive.v1") || "[]");
    return Array.isArray(data)
      ? data.filter((x) => x && typeof x.id === "string")
      : [];
  } catch {
    return [];
  }
}
const titles: Record<string, [string, string]> = {
  dashboard: [
    "Player dashboard",
    "Your next match, training session, and recent activity.",
  ],
  achievements: ["Achievements", "Milestones earned in online matches."],
  modes: ["Play modes", "Choose an opponent and set your clock."],
  lobby: ["Private rooms", "Invite a friend to play or join with a room code."],
  ranked: ["Matchmaking", "Find an opponent for a rated or casual match."],
  leaderboard: ["Leaderboard", "Follow the current season standings."],
  profile: [
    "Player profile",
    "Your results and progression across online matches.",
  ],
  history: [
    "Match history",
    "Resume an active match or review a finished game.",
  ],
  friends: ["Friends", "Find players and send match invitations."],
  login: ["Account", "Sign in to keep your competitive history."],
  about: ["About TACTIX", "Every Move Matters."],
  community: ["Community guidelines", "Keep matches fair and welcoming."],
  privacy: ["Privacy", "How TACTIX handles player data."],
  replay: ["Shared replay", "Review a finished match, move by move."],
};
export async function communityView(
  section: string,
  container: HTMLElement,
  ctx: CommunityContext,
): Promise<(() => void) | void> {
  const scope = new AbortController(),
    params = new URLSearchParams(location.hash.split("?")[1] || "");
  const root = document.createElement("section");
  root.className = "tx-community";
  const [heading, intro] = titles[section] || titles.modes;
  root.innerHTML = `<header class="tx-head"><h1>${esc(heading)}</h1><p>${esc(intro)}</p></header><div class="tx-screen"></div><div class="tx-error" role="alert"></div>`;
  container.replaceChildren(root);
  const screen = root.querySelector<HTMLElement>(".tx-screen")!,
    err = root.querySelector<HTMLElement>(".tx-error")!;
  const live = () => root.isConnected && !scope.signal.aborted;
  const draw = (markup: string) => {
    if (live()) screen.innerHTML = markup;
  };
  const card = (icon: string, title: string, body: string) =>
    `<article class="tx-card"><div class="tx-cardtop"><span class="tx-icon" aria-hidden="true">${ctx.icon(icon, 22)}</span><h2>${esc(title)}</h2></div>${body}</article>`;
  let busy = false,
    timer: ReturnType<typeof setTimeout> | undefined,
    generation = 0;
  let account: Identity | null = null,
    signup = false,
    friendsData: Friends | null = null,
    hits: Person[] | null = null,
    query = "";
  let room: Match | null = null,
    queued: Queue | null = null,
    mode = params.get("mode") === "casual" ? "casual" : "ranked",
    onlyFriends = false,
    rankSeason = "";
  function stopPoll() {
    clearTimeout(timer);
    generation++;
  }
  function poll(fn: () => Promise<void>) {
    stopPoll();
    const when = generation;
    async function step() {
      if (!live() || generation !== when) return;
      if (!busy && !document.hidden) {
        try {
          await fn();
          if (when === generation) err.textContent = "";
        } catch (e) {
          if (live() && when === generation) err.textContent = detail(e);
        }
      }
      if (live() && when === generation) timer = setTimeout(step, 1800);
    }
    timer = setTimeout(step, 1800);
  }
  async function api<T = any>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const result = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      signal: scope.signal,
      headers:
        body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await result.json().catch(() => null);
    if (!result.ok || data === null)
      throw new Error(
        data?.error || "The online service is unavailable. Please try again.",
      );
    return data as T;
  }
  async function auth() {
    account = await api<Identity>("/auth/info");
    return account;
  }
  const gate = (why: string) =>
    card(
      "user",
      "Sign in to continue",
      "<p>" +
        esc(why) +
        "</p>" +
        actions(
          button("Sign in", "account", "", true),
          nav("Play offline", "modes"),
        ),
    );
  function modes() {
    draw(
      layout(
        card(
          "cpu",
          "AI practice",
          "<p>Train against the engine. Choose a difficulty and play as X.</p>" +
            form(
              "ai",
              '<div class="tx-fields">' +
                field(
                  "Difficulty",
                  '<select name="level"><option value="1">Rookie · Random</option><option value="2" selected>Scout · Tactical</option><option value="3">Veteran · Defensive</option><option value="4">Expert · Search</option></select>',
                ) +
                clock(0) +
                "</div>" +
                actions(submit("Start AI match")),
            ),
        ),
        card(
          "users",
          "Local two-player",
          "<p>Share one device and take turns playing both sides.</p>" +
            form("local", clock(0) + actions(submit("Start local match"))),
        ),
        card(
          "link",
          "Private room",
          "<p>Invite a friend or join a match with their room code.</p>" +
            actions(nav("Open private rooms", "lobby")),
        ),
        card(
          "trophy",
          "Online opponents",
          "<p>Play an unrated match or compete for a place on the seasonal leaderboard.</p>" +
            actions(
              nav("Casual queue", "ranked?mode=casual"),
              nav("Ranked queue", "ranked?mode=ranked"),
            ),
        ),
      ),
    );
  }
  function roomForm() {
    room = null;
    draw(
      layout(
        card(
          "link",
          "Create a room",
          "<p>You play X. Share the invitation after your room opens.</p>" +
            form(
              "create-room",
              clock(0) + actions(submit("Create private room")),
            ),
        ),
        card(
          "users",
          "Join a room",
          "<p>Enter the invitation code from your opponent.</p>" +
            form(
              "join-room",
              field(
                "Room code",
                `<input name="code" maxlength="24" spellcheck="false" autocomplete="off" value="${esc(params.get("code") || "")}" required>`,
              ) + actions(submit("Join room")),
            ),
        ),
      ),
    );
  }
  function consumeRoom(data: Match) {
    if (!live()) return;
    if (data.status === "active" || data.status === "finished") {
      stopPoll();
      session("tactix.waitingRoom", null);
      room = null;
      ctx.openOnline(data);
      return;
    }
    if (data.status !== "waiting") {
      stopPoll();
      session("tactix.waitingRoom", null);
      roomForm();
      err.textContent = "This room has closed.";
      return;
    }
    const same = room?.id === data.id;
    room = data;
    if (same) return;
    session("tactix.waitingRoom", data.id);
    const invite =
      location.origin +
      location.pathname +
      location.search +
      "#lobby?code=" +
      encodeURIComponent(data.code || "");
    draw(
      card(
        "users",
        "Waiting for opponent",
        `<p>${esc(data.players.X.name)} · X · ${esc(minutesText(data.minutes))}</p><p class="tx-code">${esc(data.code)}</p><div class="tx-form">${field("Invitation link", `<input name="invite" readonly value="${esc(invite)}">`)}${actions(button("Copy invite link", "copy-invite", "", true), button("Close room", "close-room"))}</div>`,
      ),
    );
    poll(async () => {
      const next = await api<Match>(
        "/api/matches/" + encodeURIComponent(data.id),
      );
      if (room?.id === data.id) consumeRoom(next);
    });
  }
  async function lobby() {
    if (!(await auth()).userId) {
      draw(gate("Your account lets you reconnect to a private room."));
      return;
    }
    const recent = session("tactix.waitingRoom");
    if (recent && !params.get("code")) {
      try {
        const m = await api<Match>(
          "/api/matches/" + encodeURIComponent(recent),
        );
        if (m.status === "waiting" || m.status === "active") {
          consumeRoom(m);
          return;
        }
      } catch {
        /* The room may have expired. */
      }
      session("tactix.waitingRoom", null);
    }
    roomForm();
  }
  function queueForm() {
    queued = null;
    const rated = mode === "ranked";
    draw(
      card(
        "trophy",
        rated ? "Ranked matchmaking" : "Casual matchmaking",
        actions(
          button("Ranked", "ranked-mode", "", rated),
          button("Casual", "casual-mode", "", !rated),
        ) +
          "<p>" +
          (rated
            ? "Pair with a player of similar rating. Results count toward the season standings."
            : "Play another person while keeping your rating unchanged.") +
          "</p>" +
          form("queue", clock(5, !rated) + actions(submit("Find opponent"))),
      ),
    );
  }
  async function consumeQueue(q: Queue) {
    if (!live()) return;
    if (q.matchId) {
      const matched = await api<Match>(
        "/api/matches/" + encodeURIComponent(q.matchId),
      );
      if (live()) {
        stopPoll();
        if (matched.status === "active") ctx.openOnline(matched);
        else queueForm();
      }
      return;
    }
    if (!q.waiting) {
      stopPoll();
      queueForm();
      return;
    }
    if (
      queued?.waiting &&
      q.mode === queued.mode &&
      q.minutes === queued.minutes
    )
      return;
    queued = q;
    draw(
      card(
        "clock",
        "Looking for an opponent",
        `<p>${esc(human(q.mode))} · ${esc(minutesText(q.minutes || 0))}</p><p>The match starts when another player joins this queue.</p>` +
          actions(button("Cancel search", "cancel")),
      ),
    );
    poll(async () => {
      const current = await api<Queue>("/api/queue");
      if (queued?.waiting) await consumeQueue(current);
    });
  }
  async function matchmaking() {
    if (!(await auth()).userId) {
      draw(gate("Sign in to join an online queue."));
      return;
    }
    await consumeQueue(await api<Queue>("/api/queue"));
  }
  async function leaderboard() {
    const filters = new URLSearchParams();
    if (onlyFriends) filters.set("friends", "1");
    if (rankSeason) filters.set("season", rankSeason);
    const r = await api<{ players: Standing[]; tiers: Tier[]; season: string }>(
      "/api/leaderboard?" + filters.toString(),
    );
    const now = new Date(),
      quarter = now.getUTCFullYear() * 4 + Math.floor(now.getUTCMonth() / 3);
    const seasons = Array.from({ length: 8 }, (_, offset) => {
      const n = quarter - offset;
      return Math.floor(n / 4) + "-Q" + ((n % 4) + 1);
    });
    if (!seasons.includes(r.season)) seasons.unshift(r.season);
    const seasonMenu = field(
      "Season",
      '<select name="season">' +
        seasons
          .map(
            (s) =>
              '<option value="' +
              esc(s) +
              '" ' +
              (s === r.season ? "selected" : "") +
              ">" +
              esc(s) +
              "</option>",
          )
          .join("") +
        "</select>",
    );
    draw(
      card(
        "trophy",
        "Season standings",
        form("rank-season", seasonMenu + actions(submit("View season"))) +
          actions(
            button("All players", "all-ranks", "", !onlyFriends),
            button("Friends", "friend-ranks", "", onlyFriends),
          ) +
          (r.players.length
            ? `<div class="tx-tablewrap"><table><thead><tr><th>Rank</th><th>Player</th><th>Tier</th><th>Rating</th></tr></thead><tbody>${r.players.map((p) => `<tr><td>${esc(p.rank)}</td><td>${esc(p.name)}</td><td>${esc([p.tier, p.division].filter(Boolean).join(" "))}</td><td>${esc(p.rating)}</td></tr>`).join("")}</tbody></table></div>`
            : '<p class="tx-empty">No ranked results for this group yet.</p>'),
      ) +
        card(
          "shield",
          "Rank tiers",
          '<p>Minimum rating for each tier</p><div class="tx-tiers">' +
            r.tiers
              .map((t) => `<span>${esc(t.name)} · ${esc(t.min)}</span>`)
              .join("") +
            "</div>",
        ),
    );
  }
  async function profile() {
    const { profile: p, season: s } = await api<{
      profile: Profile | null;
      season: string;
    }>("/api/me");
    if (!p) {
      draw(gate("Sign in to see your profile, statistics, and achievements."));
      return;
    }
    draw(
      card(
        "user",
        p.name,
        `<p>${esc([p.tier, p.division].filter(Boolean).join(" "))} · ${esc(s)}</p><dl class="tx-metrics">` +
          [
            metric("Rating", p.rating),
            metric("Level", p.level),
            metric("XP", p.xp),
            metric("Wins", p.wins),
            metric("Losses", p.losses),
            metric("Draws", p.draws),
            metric("Streak", p.streak),
          ].join("") +
          "</dl>" +
          actions(
            nav("Match history", "history"),
            nav("Season standings", "leaderboard"),
          ),
      ) +
        layout(
          card(
            "trophy",
            "Achievements",
            list(
              p.achievements.map((x) => row(human(x), "Earned")),
              "Finish an online match to start earning achievements.",
            ),
          ),
          card(
            "user",
            "Display name",
            form(
              "rename",
              field(
                "Player name",
                `<input name="name" minlength="2" maxlength="28" required value="${esc(p.name)}">`,
              ) + actions(submit("Save name"), nav("Account", "login")),
            ),
          ),
        ),
    );
  }
  async function dashboard() {
    const { profile: p } = await api<{ profile: Profile | null }>("/api/me");
    draw(
      layout(
        card(
          "play",
          "Play",
          actions(
            nav("Resume arena", "arena", true),
            nav("Choose a mode", "modes"),
            nav("Private rooms", "lobby"),
          ),
        ),
        card(
          "target",
          "Train",
          actions(
            nav("Daily puzzle", "puzzles", true),
            nav("Interactive lessons", "tutorial"),
          ),
        ),
      ) +
        (p
          ? card(
              "user",
              p.name,
              '<dl class="tx-metrics">' +
                metric("Rating", p.rating) +
                metric("Level", p.level) +
                metric("Wins", p.wins) +
                "</dl>" +
                actions(
                  nav("Match history", "history"),
                  nav("Achievements", "achievements"),
                ),
            )
          : gate("Sign in to see your online record and achievements.")),
    );
  }
  async function achievements() {
    const { profile: p } = await api<{ profile: Profile | null }>("/api/me");
    if (!p) {
      draw(gate("Create an account to earn milestones in online games."));
      return;
    }
    const goals = [
      ["Arena debut", "Complete an online match"],
      ["First victory", "Win an online match"],
      ["Ten victories", "Win ten online matches"],
      ["Three in a row", "Win three games in succession"],
    ];
    draw(
      card(
        "trophy",
        "Your milestones",
        list(
          goals.map(([name, goal]) =>
            row(
              name,
              (p.achievements.includes(name) ? "Earned · " : "In progress · ") +
                goal,
            ),
          ),
          "",
        ),
      ),
    );
  }
  async function historyView() {
    const local = card(
      "grid",
      "On this device",
      list(
        archive().map((m) => {
          const r = m.result,
            result =
              typeof r === "string"
                ? human(r)
                : r && typeof r === "object" && "winner" in r
                  ? r.winner
                    ? String(r.winner) + " won"
                    : "Draw"
                  : "Finished";
          return row(
            m.title || human(m.mode),
            result + " · " + day(m.updatedAt),
            button("Replay", "local-replay", m.id),
          );
        }),
        "Finished local and AI matches appear here on this device.",
      ),
    );
    draw(local);
    try {
      if (!(await auth()).userId) {
        draw(local + gate("Sign in for your online match history."));
        return;
      }
      const { matches } = await api<{ matches: Summary[] }>("/api/history");
      draw(
        card(
          "globe",
          "Online matches",
          list(
            matches.map((m) =>
              row(
                human(m.mode) + " · " + (m.opponent || "Waiting for opponent"),
                [human(m.result || m.status), human(m.reason), day(m.updatedAt)]
                  .filter(Boolean)
                  .join(" · "),
                m.status === "finished"
                  ? button("Replay", "online-replay", m.id) +
                      button("Share replay", "share", m.id)
                  : m.status === "closed"
                    ? ""
                    : button("Resume", "resume", m.id),
              ),
            ),
            "Your online matches appear here after you play.",
          ),
        ) + local,
      );
    } catch (e) {
      if (live())
        err.textContent = "Online history is unavailable. " + detail(e);
    }
  }
  function friendPanel() {
    const f = friendsData;
    if (!f) return;
    const b = (name: string, action: string, p: Person, primary = false) =>
      button(name, "friend:" + action, p.id, primary);
    const relation = (p: Person) => {
      if (f.blocked.some((x) => x.id === p.id))
        return b("Unblock", "unblock", p);
      if (f.friends.some((x) => x.id === p.id))
        return b("Challenge", "challenge", p);
      if (f.incoming.some((x) => x.id === p.id))
        return b("Accept", "accept", p);
      return f.outgoing.some((x) => x.id === p.id)
        ? "<small>Request sent</small>"
        : b("Add friend", "request", p);
    };
    const result =
      hits === null
        ? ""
        : list(
            hits.map((p) =>
              row(
                p.name,
                p.online ? "Online" : "Offline",
                relation(p) +
                  (f.blocked.some((x) => x.id === p.id)
                    ? ""
                    : b("Block", "block", p) + b("Report", "report", p)),
              ),
            ),
            "No players found. Try another display name.",
          );
    draw(
      card(
        "users",
        "Find a player",
        form(
          "find",
          field(
            "Display name",
            `<input name="q" minlength="2" maxlength="40" required value="${esc(query)}" autocomplete="off">`,
          ) + actions(submit("Search players")),
        ) + result,
      ) +
        layout(
          card(
            "users",
            "Your friends",
            list(
              f.friends.map((p) =>
                row(
                  p.name,
                  p.online ? "Online" : "Offline",
                  b("Challenge", "challenge", p) + b("Remove", "remove", p),
                ),
              ),
              "Search for a player to send your first friend request.",
            ),
          ),
          card(
            "link",
            "Requests and invitations",
            list(
              [
                ...f.invites.map((i) =>
                  row(
                    i.name,
                    "Match invitation",
                    button("Join room", "accept-invite", i.code, true),
                  ),
                ),
                ...f.incoming.map((p) =>
                  row(
                    p.name,
                    "Incoming request",
                    b("Accept", "accept", p, true) + b("Decline", "decline", p),
                  ),
                ),
                ...f.outgoing.map((p) => row(p.name, "Request sent")),
              ],
              "No pending requests or invitations.",
            ) + actions(button("Refresh", "friends-refresh")),
          ),
        ) +
        (f.blocked.length
          ? card(
              "shield",
              "Blocked players",
              list(
                f.blocked.map((p) =>
                  row(p.name, "Blocked", b("Unblock", "unblock", p)),
                ),
                "",
              ),
            )
          : ""),
    );
  }
  async function refreshFriends() {
    friendsData = await api<Friends>("/api/friends");
    friendPanel();
  }
  async function friends() {
    if (!(await auth()).userId) {
      draw(gate("Sign in to find friends and send match invitations."));
      return;
    }
    await refreshFriends();
  }
  function confirmation(verb: string, id: string) {
    const p = [...(hits || []), ...(friendsData?.friends || [])].find(
      (p) => p.id === id,
    );
    const desc =
      verb === "report"
        ? "Describe what happened for the operator to review."
        : verb === "block"
          ? "Blocking limits contact from this player."
          : "This player will be removed from your friends list.";
    draw(
      card(
        "shield",
        human(verb) + " " + (p?.name || "player") + "?",
        `<p>${esc(desc)}</p>` +
          form(
            "confirm",
            `<input type="hidden" name="verb" value="${esc(verb)}"><input type="hidden" name="id" value="${esc(id)}">` +
              (verb === "report"
                ? field(
                    "Report details",
                    '<textarea name="reason" minlength="3" maxlength="500" required rows="3"></textarea>',
                  )
                : "") +
              actions(
                submit(verb === "report" ? "Submit report" : human(verb)),
                button("Cancel", "friend-cancel"),
              ),
          ),
      ),
    );
  }
  function credentials() {
    if (account?.userId) {
      draw(
        card(
          "user",
          "Signed in",
          actions(
            nav("Open profile", "profile", true),
            account.provider === "sites"
              ? '<a class="tx-btn" target="_top" href="/signout-with-chatgpt?return_to=%2F">Sign out</a>'
              : button("Sign out", "logout"),
          ),
        ),
      );
      return;
    }
    if (account?.provider === "sites") {
      const back = session("tactix.authReturn") || "#profile",
        path =
          location.pathname +
          location.search +
          (/^#[a-z]/.test(back) ? back : "#profile");
      draw(
        card(
          "user",
          "Player account",
          "<p>Continue with your ChatGPT account to play online.</p>" +
            actions(
              `<a class="tx-btn tx-primary" href="/signin-with-chatgpt?return_to=${esc(encodeURIComponent(path))}" target="_top">Sign in with ChatGPT</a>`,
            ),
        ),
      );
      return;
    }
    draw(
      card(
        "user",
        signup ? "Create an account" : "Player sign-in",
        actions(
          button("Sign in", "sign-in-tab", "", !signup),
          button("Register", "register-tab", "", signup),
        ) +
          form(
            "credentials",
            field(
              "Username",
              '<input name="username" minlength="3" maxlength="24" required autocomplete="username" autocapitalize="none" spellcheck="false">',
            ) +
              field(
                "Password",
                `<input type="password" name="password" maxlength="128" ${signup ? 'minlength="10"' : ""} required autocomplete="${signup ? "new-password" : "current-password"}">`,
              ) +
              (signup
                ? "<small>Use 3–24 letters, digits, hyphens or underscores for your username, and at least 10 characters for your password.</small>"
                : "") +
              actions(submit(signup ? "Create account" : "Sign in")),
          ),
      ),
    );
  }
  async function login() {
    await auth();
    credentials();
  }
  async function replay() {
    const token = params.get("token");
    if (!token) {
      draw(
        card(
          "grid",
          "Choose a match",
          "<p>Open a saved match or follow a shared replay link.</p>" +
            actions(nav("Match history", "history", true)),
        ),
      );
      return;
    }
    const data = await api<Match>("/api/replays/" + encodeURIComponent(token));
    if (live()) ctx.openReplay(data);
  }
  function policies() {
    if (section === "about") {
      draw(
        card(
          "grid",
          "A game of redirection",
          "<p>Each mark sends the next player to another small board. When a move points to a board you own, you choose the destination for the next mark. Claim three small boards in a line to win.</p>" +
            actions(
              nav("Play modes", "modes", true),
              nav("How to play", "tutorial"),
            ),
        ),
      );
      return;
    }
    if (section === "community") {
      draw(
        card(
          "shield",
          "Fair competition",
          "<p>Make your own decisions in rated matches. Choose a respectful display name and invite players who want to play.</p><h3>Reporting a player</h3><p>Search for a player in Friends to block contact or file a report. Include the match details so the operator can review what happened.</p>" +
            actions(nav("Open friends", "friends")),
        ),
      );
      return;
    }
    draw(
      card(
        "shield",
        "Game and account data",
        "<h3>On this device</h3><p>This browser stores offline matches, settings, and training progress. Clearing site data removes these local records.</p><h3>Online play</h3><p>The service stores account identifiers, display names, match actions, ratings, friend relationships, and reports in its database. Opponents see each other’s names, and ranked standings show player names and ratings.</p><h3>Sharing</h3><p>Anyone with access to this site and a replay link can view that finished game. Share private room codes only with intended opponents.</p><h3>Accounts</h3><p>Sites uses ChatGPT sign-in. Standalone installations manage their own login credentials and session cookies. Contact your installation operator for account or data requests.</p>",
      ),
    );
  }
  async function copy(text: string, message: string) {
    try {
      await navigator.clipboard.writeText(text);
      ctx.notify(message);
    } catch {
      const label = document.createElement("label");
      label.className = "tx-field";
      label.textContent = "Copy this link";
      const input = document.createElement("input");
      input.readOnly = true;
      input.value = text;
      label.append(input);
      screen.append(label);
      input.focus();
      input.select();
    }
  }
  async function onAction(action: string, id: string) {
    if (action.startsWith("go:")) {
      ctx.go(action.slice(3));
      return;
    }
    if (action === "account") {
      session("tactix.authReturn", location.hash);
      ctx.go("login");
      return;
    }
    if (action === "copy-invite") {
      await copy(
        screen.querySelector<HTMLInputElement>('[name="invite"]')!.value,
        "Invite link copied",
      );
      return;
    }
    if (action === "close-room" && room) {
      await api(
        "/api/matches/" + encodeURIComponent(room.id) + "/actions",
        "POST",
        { type: "leave", id: crypto.randomUUID(), version: room.version },
      );
      stopPoll();
      session("tactix.waitingRoom", null);
      roomForm();
      return;
    }
    if (action === "ranked-mode" || action === "casual-mode") {
      mode = action === "ranked-mode" ? "ranked" : "casual";
      queueForm();
      return;
    }
    if (action === "cancel") {
      await consumeQueue(await api<Queue>("/api/queue", "DELETE"));
      return;
    }
    if (action === "all-ranks" || action === "friend-ranks") {
      onlyFriends = action === "friend-ranks";
      if (onlyFriends && !(await auth()).userId) {
        draw(gate("Sign in to see your friends’ standings."));
        return;
      }
      await leaderboard();
      return;
    }
    if (action === "local-replay") {
      const found = archive().find((m) => m.id === id);
      if (!found)
        throw new Error("This replay is no longer saved on this device.");
      ctx.openReplay(found);
      return;
    }
    if (action === "online-replay" || action === "resume") {
      const m = await api<Match>("/api/matches/" + encodeURIComponent(id));
      if (live()) {
        if (action === "online-replay") ctx.openReplay(m);
        else consumeRoom(m);
      }
      return;
    }
    if (action === "share") {
      const data = await api<{ token: string }>(
        "/api/matches/" + encodeURIComponent(id) + "/share",
        "POST",
        {},
      );
      await copy(
        location.origin +
          location.pathname +
          location.search +
          "#replay?token=" +
          encodeURIComponent(data.token),
        "Replay link copied",
      );
      return;
    }
    if (action === "friends-refresh") {
      await refreshFriends();
      return;
    }
    if (action === "friend-cancel") {
      friendPanel();
      return;
    }
    if (action === "accept-invite") {
      consumeRoom(await api<Match>("/api/rooms/join", "POST", { code: id }));
      return;
    }
    if (action.startsWith("friend:")) {
      const verb = action.slice(7);
      if (["block", "report", "remove"].includes(verb)) {
        confirmation(verb, id);
        return;
      }
      if (verb === "challenge") {
        consumeRoom(
          await api<Match>("/api/rooms", "POST", { invitee: id, minutes: 0 }),
        );
        return;
      }
      await api("/api/friends", "POST", { action: verb, id });
      await refreshFriends();
      return;
    }
    if (action === "sign-in-tab" || action === "register-tab") {
      signup = action === "register-tab";
      credentials();
      return;
    }
    if (action === "logout") {
      await api("/auth/logout", "POST", {});
      session("tactix.waitingRoom", null);
      ctx.signedOut();
      await login();
      ctx.notify("Signed out");
      return;
    }
    if (action === "retry") {
      await load();
    }
  }
  async function onForm(key: string, data: FormData) {
    const v = (key: string) => String(data.get(key) || "");
    if (key === "ai" || key === "local") {
      ctx.startLocal(key, Number(v("level") || 1), Number(v("minutes")));
      return;
    }
    if (key === "create-room") {
      consumeRoom(
        await api<Match>("/api/rooms", "POST", {
          minutes: Number(v("minutes")),
        }),
      );
      return;
    }
    if (key === "join-room") {
      consumeRoom(
        await api<Match>("/api/rooms/join", "POST", {
          code: v("code").trim().toUpperCase(),
        }),
      );
      return;
    }
    if (key === "queue") {
      await consumeQueue(
        await api<Queue>("/api/queue", "POST", {
          mode,
          minutes: Number(v("minutes")),
        }),
      );
      return;
    }
    if (key === "rank-season") {
      rankSeason = v("season");
      await leaderboard();
      return;
    }
    if (key === "rename") {
      await api("/api/me", "PATCH", { name: v("name").trim() });
      await profile();
      ctx.notify("Display name saved");
      return;
    }
    if (key === "find") {
      query = v("q").trim();
      const result = await api<{ players: Person[] }>(
        "/api/players?q=" + encodeURIComponent(query),
      );
      hits = result.players.filter((p) => p.id !== account?.userId);
      friendPanel();
      return;
    }
    if (key === "confirm") {
      const verb = v("verb");
      await api("/api/friends", "POST", {
        action: verb,
        id: v("id"),
        ...(verb === "report" ? { reason: v("reason").trim() } : {}),
      });
      await refreshFriends();
      ctx.notify(verb === "report" ? "Report submitted" : "Friends updated");
      return;
    }
    if (key === "credentials") {
      await api("/auth/" + (signup ? "register" : "login"), "POST", {
        username: v("username").trim(),
        password: v("password"),
      });
      const next = session("tactix.authReturn");
      session("tactix.authReturn", null);
      ctx.notify(signup ? "Account created" : "Signed in");
      ctx.go(next && /^#[a-z]/.test(next) ? next.slice(1) : "profile");
    }
  }
  async function run(fn: () => Promise<void>, el?: HTMLButtonElement | null) {
    if (busy) return;
    busy = true;
    err.textContent = "";
    if (el) el.disabled = true;
    try {
      await fn();
    } catch (e) {
      if (live()) err.textContent = detail(e);
    } finally {
      busy = false;
      if (el?.isConnected) el.disabled = false;
    }
  }
  root.addEventListener(
    "click",
    (e) => {
      const el =
        e.target instanceof Element
          ? e.target.closest<HTMLButtonElement>("button[data-act]")
          : null;
      if (el)
        void run(() => onAction(el.dataset.act!, el.dataset.id || ""), el);
    },
    { signal: scope.signal },
  );
  root.addEventListener(
    "submit",
    (e) => {
      if (!(e.target instanceof HTMLFormElement) || !e.target.dataset.form)
        return;
      e.preventDefault();
      const f = e.target,
        data = new FormData(f);
      void run(
        () => onForm(f.dataset.form!, data),
        f.querySelector<HTMLButtonElement>('button[type="submit"]'),
      );
    },
    { signal: scope.signal },
  );
  async function load() {
    draw('<p role="status">Loading…</p>');
    const screens: Record<string, () => void | Promise<void>> = {
      dashboard,
      achievements,
      modes,
      lobby,
      ranked: matchmaking,
      leaderboard,
      profile,
      history: historyView,
      friends,
      login,
      replay,
      about: policies,
      community: policies,
      privacy: policies,
    };
    try {
      await (screens[section] || modes)();
    } catch (e) {
      if (live()) {
        draw(
          card(
            "globe",
            "Unable to open this screen",
            actions(button("Try again", "retry"), nav("Play modes", "modes")),
          ),
        );
        err.textContent = detail(e);
      }
    }
  }
  void load();
  return () => {
    stopPoll();
    scope.abort();
  };
}
