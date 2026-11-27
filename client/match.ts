import {
  actorToAct,
  applyAction,
  finishGame,
  isAction,
  newGame,
  other,
} from "../shared/engine.js";
import type { Action, Player, State } from "../shared/engine.js";

export interface Move {
  actor: Player;
  action: Action;
}
type Mode = "local" | "ai" | "online";
type Clocks = Record<Player, number | null>;
interface Entry extends Move {
  clocks: Clocks;
}
interface Seat {
  id: string;
  name: string;
  online: boolean;
}
interface Event {
  type: string;
  actor: Player;
  board?: number;
  cell?: number;
  version: number;
  time: number;
  reaction?: string;
}
export interface Snapshot {
  id: string;
  code: string | null;
  mode: string;
  status: "waiting" | "active" | "finished" | "closed";
  you: Player | null;
  players: { X: Seat; O: Seat | null };
  state: State;
  version: number;
  minutes: number;
  clocks: Clocks & { running: Player | null; asOf: number };
  drawOffer: Player | null;
  rematchVotes: string[];
  rematchId: string | null;
  events: Event[];
  season: string;
}
interface Intent {
  type: string;
  board?: number;
  cell?: number;
  reaction?: string;
}
interface Submission extends Intent {
  id: string;
  version: number;
}
interface Save {
  id: string;
  mode: "ai" | "local";
  opener: Player;
  level: number;
  minutes: number;
  drill: boolean;
  entries: Entry[];
  cursor: number;
  clocks: Clocks;
  since: number;
  result: State["outcome"];
  offer: Player | null;
}
export const DRILL_OPENING: Action[] = [
  [0, 4],
  [4, 2],
  [2, 6],
  [6, 8],
  [8, 4],
  [4, 4],
  [4, 0],
  [0, 2],
  [2, 1],
  [1, 7],
  [7, 5],
  [5, 3],
  [3, 6],
  [6, 4],
].map(([board, cell]) => ({ type: "mark", board, cell }));

const SAVE = "tactix.match.v2",
  ONLINE = "tactix.online.v2",
  ARCHIVE = "tactix.archive.v1";
const presets = [0, 1, 3, 5, 10];
const newClocks = (min: number): Clocks => ({
  X: min ? min * 60000 : null,
  O: min ? min * 60000 : null,
});
const player = (v: unknown): v is Player => v === "X" || v === "O";
const validClocks = (v: Clocks | null): boolean =>
  Boolean(
    v &&
      [v.X, v.O].every(
        (n) =>
          n === null || (typeof n === "number" && Number.isFinite(n) && n >= 0),
      ),
  );
function read(k: string): any {
  try {
    return JSON.parse(globalThis.localStorage?.getItem(k) || "null");
  } catch {
    return null;
  }
}
function write(k: string, v: unknown): void {
  try {
    globalThis.localStorage?.setItem(k, JSON.stringify(v));
  } catch {
    /* Storage may be disabled. */
  }
}
function remove(k: string): void {
  try {
    globalThis.localStorage?.removeItem(k);
  } catch {
    /* Device storage unavailable. */
  }
}
function errorText(e: unknown): string {
  return e instanceof Error ? e.message : "The action could not be completed.";
}
class ServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class MatchSession {
  state = newGame();
  initial = newGame();
  mode: Mode = "ai";
  level = 2;
  minutes = 0;
  title = "Opening drill";
  players: Record<Player, string> = { X: "You", O: "Tactix AI" };
  history: Move[] = [];
  you: Player | null = "X";
  online: Snapshot | null = null;
  connection: "local" | "online" | "reconnecting" = "local";
  drawOffer: Player | null = null;
  busy = false;

  private save!: Save;
  private floor = 0;
  private generation = 0;
  private worker: Worker | null = null;
  private stream: EventSource | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private think: ReturnType<typeof setTimeout> | null = null;
  private redoStack: number[] = [];
  private pending: Submission | null = null;
  private syncing = false;
  private sending = false;
  private received = 0;
  private disposed = false;

  constructor(
    private onChange: () => void,
    private onError: (message: string) => void = () => {},
  ) {
    const resume = read(ONLINE);
    if (
      resume?.snapshot?.id &&
      ["waiting", "active", "finished"].includes(resume.snapshot.status) &&
      resume.snapshot.players?.X &&
      resume.snapshot.state?.cells?.length === 9 &&
      Array.isArray(resume.snapshot.events)
    ) {
      this.pending = resume.pending ?? null;
      this.enterOnline(resume.snapshot, true);
    } else {
      if (!this.restore()) this.reset("ai", 2, 0, true, "X");
      queueMicrotask(() => this.arm());
    }
  }
  get myTurn(): boolean {
    if (this.busy || this.disposed || this.state.outcome) return false;
    if (
      this.mode === "online" &&
      (this.connection !== "online" || this.online?.status !== "active")
    )
      return false;
    return this.mode === "local" || actorToAct(this.state) === this.you;
  }
  get canUndo(): boolean {
    if (
      this.mode === "online" ||
      this.state.outcome ||
      this.save.cursor <= this.floor
    )
      return false;
    return (
      this.mode === "local" ||
      this.save.entries
        .slice(this.floor, this.save.cursor)
        .some((e) => e.actor === "X" && e.action.type === "mark")
    );
  }
  get canRedo(): boolean {
    return (
      this.mode !== "online" &&
      !this.state.outcome &&
      this.save.cursor < this.save.entries.length
    );
  }
  clock(side: Player): number | null {
    if (this.mode === "online") {
      const c = this.online?.clocks;
      return !c || c[side] === null
        ? null
        : Math.max(
            0,
            c[side]! -
              (c.running === side
                ? Math.max(0, Date.now() - this.received)
                : 0),
          );
    }
    const n = this.save.clocks[side];
    return n === null
      ? null
      : Math.max(
          0,
          n -
            (!this.state.outcome && actorToAct(this.state) === side
              ? Math.max(0, Date.now() - this.save.since)
              : 0),
        );
  }
  start(mode: "local" | "ai", level = 2, minutes = 0): void {
    this.stop();
    this.reset(mode, level, minutes, false, "X");
    this.arm();
    this.changed();
  }
  private reset(
    mode: "local" | "ai",
    level: number,
    minutes: number,
    drill: boolean,
    opener: Player,
  ): void {
    remove(ONLINE);
    const s: Save = {
      id: crypto.randomUUID(),
      mode,
      opener,
      level: Math.max(1, Math.min(4, Number.isInteger(level) ? level : 2)),
      minutes: presets.includes(minutes) ? minutes : 0,
      drill,
      entries: [],
      cursor: 0,
      clocks: newClocks(presets.includes(minutes) ? minutes : 0),
      since: Date.now(),
      result: null,
      offer: null,
    };
    let state = newGame(opener);
    for (const a of drill ? DRILL_OPENING : []) {
      const actor = actorToAct(state);
      state = applyAction(state, actor, a);
      s.entries.push({ actor, action: a, clocks: { ...s.clocks } });
    }
    s.cursor = s.entries.length;
    this.setLocal(s, state);
    this.persist();
  }
  private setLocal(s: Save, state: State): void {
    this.save = s;
    this.state = state;
    this.initial = newGame(s.opener);
    this.floor = s.drill ? DRILL_OPENING.length : 0;
    this.history = s.entries.slice(0, s.cursor);
    this.mode = s.mode;
    this.minutes = s.minutes;
    this.level = s.level;
    this.online = null;
    this.pending = null;
    this.connection = "local";
    this.drawOffer = s.offer;
    this.busy = false;
    this.redoStack = [];
    this.title = s.drill
      ? "Opening drill"
      : s.mode === "local"
        ? "Local match"
        : "AI practice";
    this.players =
      s.mode === "local"
        ? { X: "Player X", O: "Player O" }
        : { X: "You", O: "Tactix AI" };
    this.you = s.mode === "ai" ? "X" : null;
  }
  private restore(): boolean {
    const s = read(SAVE) as Save | null;
    if (
      !s ||
      typeof s.id !== "string" ||
      !["ai", "local"].includes(s.mode) ||
      !player(s.opener) ||
      !presets.includes(s.minutes) ||
      !Number.isInteger(s.level) ||
      s.level < 1 ||
      s.level > 4 ||
      !validClocks(s.clocks) ||
      !Number.isFinite(s.since) ||
      !Array.isArray(s.entries) ||
      s.entries.length > 162 ||
      !Number.isInteger(s.cursor) ||
      s.cursor > s.entries.length ||
      s.cursor < (s.drill ? DRILL_OPENING.length : 0) ||
      (s.offer !== null && !player(s.offer))
    )
      return false;
    try {
      let current = newGame(s.opener),
        chosen = current;
      for (let i = 0; i < s.entries.length; i++) {
        const e = s.entries[i];
        if (!validClocks(e.clocks)) return false;
        current = applyAction(current, e.actor, e.action);
        if (i + 1 === s.cursor) chosen = current;
      }
      if (s.result && !chosen.outcome) {
        if (
          !["resignation", "accepted_draw", "timeout"].includes(
            s.result.reason,
          ) ||
          (s.result.winner !== null && !player(s.result.winner))
        )
          return false;
        chosen = finishGame(chosen, s.result.winner, s.result.reason);
      }
      this.setLocal(s, chosen);
      return true;
    } catch {
      return false;
    }
  }
  private persist(): void {
    write(SAVE, this.save);
  }
  private changed(): void {
    if (!this.disposed) this.onChange();
  }
  private charge(): void {
    const actor = actorToAct(this.state);
    this.save.clocks[actor] = this.clock(actor);
    this.save.since = Date.now();
  }
  private expired(): boolean {
    if (this.mode === "online" || this.state.outcome) return false;
    const actor = actorToAct(this.state);
    if (this.clock(actor) !== 0) return false;
    this.save.clocks[actor] = 0;
    this.finish(other(actor), "timeout");
    return true;
  }
  private arm(): void {
    if (
      this.disposed ||
      this.mode === "online" ||
      this.state.outcome ||
      this.expired()
    )
      return;
    if (this.minutes && !this.tick)
      this.tick = setInterval(() => this.expired(), 250);
    if (this.mode === "ai" && !this.busy && actorToAct(this.state) === "O")
      this.bot();
  }
  async act(action: Action): Promise<void> {
    if (!this.myTurn) {
      this.onError(
        this.state.outcome ? "The match has ended." : "Wait for your turn.",
      );
      return;
    }
    if (this.mode === "online") {
      await this.intent(action);
      return;
    }
    try {
      this.move(action);
    } catch (e) {
      this.onError(errorText(e));
    }
  }
  private move(action: Action): void {
    if (this.expired()) return;
    const actor = actorToAct(this.state),
      next = applyAction(this.state, actor, action);
    this.charge();
    this.save.entries.splice(this.save.cursor);
    this.redoStack = [];
    this.save.entries.push({ action, actor, clocks: { ...this.save.clocks } });
    this.save.cursor++;
    this.history = this.save.entries.slice(0, this.save.cursor);
    this.state = next;
    this.save.offer = this.drawOffer = null;
    if (next.outcome) {
      this.stop();
      this.archive();
    }
    this.persist();
    this.arm();
    this.changed();
  }
  private bot(): void {
    this.busy = true;
    const epoch = this.generation;
    const valid = () => epoch === this.generation && !this.disposed;
    const deliver = (a: Action) => {
      if (!valid()) return;
      this.worker?.terminate();
      this.worker = null;
      this.busy = false;
      this.move(a);
    };
    const fallback = async () => {
      if (!valid()) return;
      try {
        const { chooseAction } = await import("../shared/ai.js");
        if (valid())
          deliver(
            chooseAction(this.state, this.level, {
              budgetMs: 70,
              maxNodes: 800,
            }),
          );
      } catch (e) {
        if (valid()) {
          this.busy = false;
          this.onError(errorText(e));
          this.changed();
        }
      }
    };
    this.think = setTimeout(() => {
      this.think = null;
      if (!valid()) return;
      try {
        this.worker = new Worker(new URL("./bot-worker.js", import.meta.url), {
          type: "module",
        });
        this.worker.onmessage = (e) => {
          if (valid()) {
            if (isAction(e.data.action)) deliver(e.data.action);
            else void fallback();
          }
        };
        this.worker.onerror = () => {
          if (valid()) {
            this.worker?.terminate();
            this.worker = null;
            void fallback();
          }
        };
        this.worker.postMessage({ state: this.state, level: this.level });
      } catch {
        void fallback();
      }
    }, 280);
  }
  private stop(): void {
    this.generation++;
    this.stream?.close();
    this.stream = null;
    this.worker?.terminate();
    this.worker = null;
    if (this.think !== null) clearTimeout(this.think);
    if (this.tick !== null) clearInterval(this.tick);
    this.think = this.tick = null;
    this.busy = this.syncing = this.sending = false;
  }
  undo(): void {
    if (!this.canUndo) return;
    let i = this.save.cursor - 1;
    while (
      i > this.floor &&
      (this.save.entries[i].action.type === "select" ||
        (this.mode === "ai" && this.save.entries[i].actor === "O"))
    )
      i--;
    this.redoStack.push(this.save.cursor);
    this.seek(i);
  }
  redo(): void {
    if (!this.canRedo) return;
    const stop = this.redoStack.pop();
    let i = stop ?? this.save.cursor + 1;
    if (stop === undefined)
      while (
        i < this.save.entries.length &&
        (this.save.entries[i].action.type === "select" ||
          (this.mode === "ai" && this.save.entries[i].actor === "O"))
      )
        i++;
    this.seek(i);
  }
  private seek(i: number): void {
    this.stop();
    this.save.cursor = i;
    this.history = this.save.entries.slice(0, i);
    this.state = this.history.reduce(
      (s, e) => applyAction(s, e.actor, e.action),
      this.initial,
    );
    this.save.clocks = {
      ...(i ? this.save.entries[i - 1].clocks : newClocks(this.minutes)),
    };
    this.save.since = Date.now();
    this.save.result = this.save.offer = this.drawOffer = null;
    this.persist();
    this.arm();
    this.changed();
  }
  restart(): void {
    if (this.mode === "online") {
      this.onError("Both players can request a rematch after this game.");
      return;
    }
    this.stop();
    this.reset(
      this.mode,
      this.level,
      this.minutes,
      this.save.drill,
      this.save.opener,
    );
    this.arm();
    this.changed();
  }
  async rematch(): Promise<void> {
    if (!this.state.outcome) {
      this.onError("Finish the current match first.");
      return;
    }
    if (this.mode === "online") {
      await this.intent({ type: "rematch" });
      return;
    }
    this.stop();
    this.reset(
      this.mode,
      this.level,
      this.minutes,
      false,
      other(this.save.opener),
    );
    this.arm();
    this.changed();
  }
  async resign(): Promise<void> {
    if (this.mode === "online") {
      await this.intent({ type: "resign" });
      return;
    }
    if (this.state.outcome || this.expired()) return;
    this.charge();
    this.finish(
      other(this.mode === "ai" ? "X" : actorToAct(this.state)),
      "resignation",
    );
  }
  async offerDraw(): Promise<void> {
    if (this.mode === "online") {
      await this.intent({ type: "draw_offer" });
      return;
    }
    if (this.state.outcome || this.drawOffer || this.expired()) return;
    if (this.mode === "ai") {
      this.charge();
      this.finish(null, "accepted_draw");
      return;
    }
    this.save.offer = this.drawOffer = actorToAct(this.state);
    this.persist();
    this.changed();
  }
  async respondDraw(accept: boolean): Promise<void> {
    if (this.mode === "online") {
      await this.intent({ type: accept ? "draw_accept" : "draw_decline" });
      return;
    }
    if (!this.drawOffer || this.state.outcome || this.expired()) return;
    if (accept) {
      this.charge();
      this.finish(null, "accepted_draw");
    } else {
      this.drawOffer = this.save.offer = null;
      this.persist();
      this.changed();
    }
  }
  private finish(winner: Player | null, reason: string): void {
    this.stop();
    this.state = finishGame(this.state, winner, reason);
    this.drawOffer = this.save.offer = null;
    this.archive();
    this.persist();
    this.changed();
  }
  private archive(): void {
    this.save.result = this.state.outcome;
    const winner = this.state.outcome?.winner,
      rows = read(ARCHIVE);
    write(
      ARCHIVE,
      [
        {
          id: this.save.id,
          mode: this.mode,
          title: this.title,
          result: winner
            ? this.mode === "ai"
              ? winner === "X"
                ? "Win"
                : "Loss"
              : winner + " wins"
            : "Draw",
          updatedAt: Date.now(),
          actions: this.history.map((e) => e.action),
          initial: this.initial,
          final: this.state,
        },
        ...(Array.isArray(rows)
          ? rows.filter((e) => e?.id !== this.save.id)
          : []),
      ].slice(0, 100),
    );
  }
  openOnline(snapshot: Snapshot): void {
    this.stop();
    this.pending = null;
    this.enterOnline(snapshot, false);
    this.changed();
  }
  private enterOnline(snapshot: Snapshot, resume: boolean): void {
    this.mode = "online";
    this.initial = newGame();
    this.connection = resume ? "reconnecting" : "online";
    this.adopt(snapshot);
    if (typeof EventSource !== "undefined") {
      const epoch = this.generation;
      void fetch("/auth/info", { cache: "no-store" })
        .then((r) => r.json())
        .then((info) => {
          if (!this.current(epoch, snapshot.id) || !info.matchStream) return;
          this.stream = new EventSource(
            "/api/matches/" + encodeURIComponent(snapshot.id) + "/stream",
          );
          this.stream.addEventListener("changed", () => {
            void this.retryOnline();
          });
        })
        .catch(() => {});
    }
    this.tick = setInterval(() => {
      if (this.online?.status !== "closed") void this.retryOnline();
    }, 1800);
    if (resume)
      queueMicrotask(() => {
        void this.retryOnline();
      });
  }
  private adopt(s: Snapshot): void {
    this.online = s;
    this.received = Date.now();
    this.state = s.state;
    this.minutes = s.minutes;
    this.you = s.you;
    this.drawOffer = s.drawOffer;
    this.title =
      s.mode === "ranked"
        ? "Ranked match"
        : s.mode === "casual"
          ? "Casual match"
          : "Friend match";
    this.players = {
      X: s.players.X.name,
      O: s.players.O?.name || "Waiting for opponent",
    };
    this.history = [];
    for (const e of s.events) {
      const a =
        e.type === "mark"
          ? { type: "mark", board: e.board, cell: e.cell }
          : e.type === "select"
            ? { type: "select", board: e.board }
            : null;
      if (player(e.actor) && isAction(a))
        this.history.push({ actor: e.actor, action: a });
    }
    this.busy = Boolean(this.pending);
    write(ONLINE, { snapshot: s, pending: this.pending });
  }
  private current(epoch: number, id: string): boolean {
    return (
      !this.disposed &&
      this.mode === "online" &&
      this.generation === epoch &&
      this.online?.id === id
    );
  }
  private async request(
    path: string,
    init: RequestInit = {},
  ): Promise<Snapshot> {
    const response = await fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
      ...init,
    });
    const body = await response.json();
    if (!response.ok)
      throw new ServiceError(
        response.status,
        body.error || "Match request failed.",
      );
    return body as Snapshot;
  }
  private async followRematch(
    s: Snapshot,
    epoch: number,
    id: string,
  ): Promise<void> {
    if (!s.rematchId) return;
    const next = await this.request(
      "/api/matches/" + encodeURIComponent(s.rematchId),
    );
    if (this.current(epoch, id)) this.openOnline(next);
  }
  async retryOnline(): Promise<void> {
    if (
      this.disposed ||
      this.mode !== "online" ||
      !this.online ||
      this.syncing ||
      this.sending
    )
      return;
    if (this.pending) {
      await this.send();
      return;
    }
    const epoch = this.generation,
      id = this.online.id;
    this.syncing = true;
    try {
      const s = await this.request("/api/matches/" + encodeURIComponent(id));
      if (!this.current(epoch, id)) return;
      const old = this.online,
        wasOffline = this.connection !== "online";
      if (s.version >= old.version) this.adopt(s);
      this.connection = "online";
      if (
        wasOffline ||
        s.version > old.version ||
        s.players.X.online !== old.players.X.online ||
        s.players.O?.online !== old.players.O?.online
      )
        this.changed();
      await this.followRematch(s, epoch, id);
    } catch (e) {
      if (
        this.current(epoch, id) &&
        e instanceof ServiceError &&
        [401, 403, 404].includes(e.status)
      ) {
        this.start("local");
        this.onError("This account no longer has access to the online match.");
        return;
      }
      if (this.current(epoch, id) && this.connection !== "reconnecting") {
        this.connection = "reconnecting";
        this.changed();
        if (e instanceof ServiceError) this.onError(e.message);
      }
    } finally {
      if (this.generation === epoch) this.syncing = false;
    }
  }
  private async intent(fields: Intent): Promise<void> {
    if (
      !this.online ||
      this.pending ||
      this.sending ||
      this.connection !== "online"
    ) {
      this.onError("Wait for the server to synchronize.");
      return;
    }
    this.pending = {
      ...fields,
      id: crypto.randomUUID(),
      version: this.online.version,
    };
    this.busy = true;
    write(ONLINE, { snapshot: this.online, pending: this.pending });
    this.changed();
    await this.send();
  }
  private async send(): Promise<void> {
    if (!this.pending || !this.online || this.sending || this.disposed) return;
    const epoch = this.generation,
      id = this.online.id;
    this.sending = true;
    try {
      const s = await this.request(
        "/api/matches/" + encodeURIComponent(id) + "/actions",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(this.pending),
        },
      );
      if (!this.current(epoch, id)) return;
      this.pending = null;
      this.connection = "online";
      this.adopt(s.version >= this.online.version ? s : this.online);
      this.changed();
      await this.followRematch(s, epoch, id);
    } catch (e) {
      if (!this.current(epoch, id)) return;
      if (e instanceof ServiceError && e.status < 500) {
        this.pending = null;
        this.busy = false;
        write(ONLINE, { snapshot: this.online, pending: null });
        this.onError(e.message);
        if ([401, 403, 404].includes(e.status)) {
          this.start("local");
          return;
        }
      } else if (this.connection !== "reconnecting")
        this.onError(
          "Connection interrupted. Your action will retry when the server responds.",
        );
      this.connection = "reconnecting";
      this.changed();
    } finally {
      if (epoch === this.generation) this.sending = false;
    }
  }
  async react(reaction: string): Promise<void> {
    if (this.mode === "online") await this.intent({ type: "react", reaction });
  }
  async leave(): Promise<void> {
    if (this.mode === "online") await this.intent({ type: "leave" });
  }
  dispose(): void {
    this.disposed = true;
    this.stop();
  }
}
