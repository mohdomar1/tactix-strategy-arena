import { MatchSession, type Snapshot } from "./match.js";
import { showResultModal, closeResultModal } from "./result-modal.js";
import { actorToAct, type Player } from "../shared/engine.js";
import {
  board,
  boardAction,
  coordinate,
  describe,
  esc,
  mark,
  navigateBoard,
} from "./board.js";
import { communityView } from "./community.js";
import { practice, replay } from "./practice.js";
import { manageSpectators, watchGame } from "./spectators.js";
import { icon } from "./icons.js";
import { chooseAction, explainAction } from "../shared/ai.js";

type Preferences = { theme: "dark" | "light"; sound: boolean; motion: boolean };
type DialogOption = { name: string; act?: () => void };
const root = document.querySelector<HTMLElement>("#main")!;
const modal = document.querySelector<HTMLDialogElement>("#modal")!;
const toast = document.querySelector<HTMLElement>("#toast")!;
const route = () => location.hash.slice(1).split("?")[0] || "arena";
const go = (page: string) => {
  location.hash = page;
};
let noticeTimer: ReturnType<typeof setTimeout>,
  routeEpoch = 0;
let cleanup: (() => void) | undefined,
  reviewHint = "",
  record: Parameters<typeof replay>[1] | null = null;
let seenOutcome: unknown = null;
let preferencesRevision = 0;
const prefs: Preferences = { theme: "dark", sound: false, motion: true };
function assignPrefs(value: Partial<Preferences> | null) {
  if (!value) return;
  if (value.theme === "dark" || value.theme === "light")
    prefs.theme = value.theme;
  if (typeof value.motion === "boolean") prefs.motion = value.motion;
  if (typeof value.sound === "boolean") prefs.sound = value.sound;
}
function applyPrefs() {
  document.documentElement.dataset.theme = prefs.theme;
  document.documentElement.classList.toggle("no-motion", !prefs.motion);
}
try {
  assignPrefs(JSON.parse(localStorage.getItem("tactix.settings") || "null"));
} catch {}
applyPrefs();
function notify(message: string) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (toast.hidden = true), 4500);
}
function beep() {
  if (!prefs.sound) return;
  try {
    const audio = new AudioContext(),
      oscillator = audio.createOscillator(),
      gain = audio.createGain();
    oscillator.connect(gain);
    gain.connect(audio.destination);
    gain.gain.value = 0.035;
    oscillator.frequency.value = 520;
    oscillator.start();
    oscillator.stop(audio.currentTime + 0.07);
    oscillator.onended = () => void audio.close();
  } catch {}
}
function dialog(title: string, message: string, buttons: DialogOption[]) {
  if (modal.open) modal.close();
  modal.querySelector("h2")!.textContent = title;
  modal.querySelector("p")!.textContent = message;
  modal.querySelector(".controls")!.replaceChildren(
    ...buttons.map((b, i) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = i === buttons.length - 1 ? "primary" : "action";
      el.textContent = b.name;
      el.onclick = () => {
        modal.close();
        b.act?.();
      };
      return el;
    }),
  );
  modal.showModal();
}
const newSession = () =>
  new MatchSession(() => {
    if (route() === "arena") {
      reviewHint = "";
      drawArena();
    }
  }, notify);
let match = newSession();
function signedOut() {
  match.dispose();
  try {
    localStorage.removeItem("tactix.online.v2");
    sessionStorage.removeItem("tactix.waitingRoom");
  } catch {}
  record = null;
  seenOutcome = null;
  reviewHint = "";
  match = newSession();
  if (route() === "arena") drawArena();
}
function btn(id: string, name: string, symbol: string, disabled = false) {
  return (
    '<button type="button" class="action" data-command="' +
    id +
    '" ' +
    (disabled ? "disabled" : "") +
    ">" +
    icon(symbol, 16) +
    " " +
    esc(name) +
    "</button>"
  );
}
function clockText(p: Player) {
  const milliseconds = match.clock(p);
  if (milliseconds === null) return "∞";
  const seconds = Math.ceil(milliseconds / 1000);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}
function competitor(p: Player) {
  return (
    '<div class="competitor ' +
    p.toLowerCase() +
    '"><span class="avatar">' +
    mark(p) +
    "</span><div><strong>" +
    esc(match.players[p]) +
    "</strong><small>Player " +
    p +
    '</small></div><span class="clock" data-clock="' +
    p +
    '">' +
    clockText(p) +
    "</span></div>"
  );
}
function overview(label: string) {
  const s = match.state;
  const map = s.boards
    .map((owner, index) => {
      const target = s.forcedBoard === index;
      return (
        '<span class="' +
        (owner?.toLowerCase() ?? "") +
        (target ? " target" : "") +
        '" aria-label="Board ' +
        coordinate(index) +
        ", " +
        (owner === "D"
          ? "drawn"
          : owner
            ? "owned by " + owner
            : target
              ? "forced"
              : "open") +
        '">' +
        esc(owner ?? (target ? "•" : "")) +
        "</span>"
      );
    })
    .join("");
  const help = s.outcome
    ? "Game complete."
    : s.controller
      ? s.controller + " chooses where " + s.nextMarkPlayer + " must mark."
      : s.forcedBoard === null
        ? "Choose any open sector."
        : "Play in the highlighted sector.";
  const mode =
    match.mode === "ai"
      ? "AI practice"
      : match.mode === "local"
        ? "Local two-player"
        : match.title;
  return (
    '<section class="panel"><div class="panel-head"><span class="eyebrow">' +
    icon("pulse") +
    " Match overview</span>" +
    '<span class="pill">' +
    esc(mode) +
    "</span></div><h2>" +
    esc(match.title) +
    '</h2><div class="state-grid">' +
    '<div class="minimap" aria-label="Sector ownership">' +
    map +
    "</div><div><strong>" +
    esc(label) +
    "</strong><p>" +
    esc(help) +
    "</p><small>" +
    s.boards.filter(Boolean).length +
    " / 9 sectors closed</small></div></div></section>"
  );
}
function moveLog() {
  const entries = match.history
    .map(
      (entry, i) =>
        '<li><span class="move-number">' +
        String(i + 1).padStart(2, "0") +
        '</span><b class="' +
        entry.actor.toLowerCase() +
        '">' +
        entry.actor +
        "</b><span>" +
        describe(entry.action) +
        "</span></li>",
    )
    .reverse();
  return (
    '<section class="panel"><div class="panel-head"><span class="eyebrow">' +
    icon("list") +
    ' Move history</span><span class="pill">' +
    entries.length +
    ' actions</span></div><ol class="logrows" aria-label="Latest actions first">' +
    (entries.join("") || "<li>Waiting for the first move.</li>") +
    "</ol></section>"
  );
}
function controls() {
  const online = match.mode === "online",
    ended = Boolean(match.state.outcome);
  const controls: string[] = [];
  if (online) {
    controls.push(
      btn("sync", match.connection === "online" ? "Sync" : "Reconnect", "link"),
    );
    if (!ended)
      controls.push(
        btn("react", "React", "user"),
        btn("spectators", "Spectators", "eye"),
      );
  } else {
    controls.push(
      btn("undo", "Undo", "undo", !match.canUndo),
      btn("redo", "Redo", "redo", !match.canRedo),
      btn("restart", "Restart", "play"),
    );
  }
  if (ended) {
    controls.push(
      btn("rematch", "Rematch", "play"),
      btn("view-result", "View Result", "eye"),
    );
  } else {
    controls.push(btn("resign", "Resign", "flag"));
    if (!match.drawOffer)
      controls.push(btn("draw", "Offer draw", "flag", online && !match.myTurn));
    else if (!online || match.drawOffer !== match.you)
      controls.push(
        btn("accept", "Accept draw", "flag"),
        btn("decline", "Decline", "flag"),
      );
    else controls.push("<span>Draw offered</span>");
    if (!online) controls.push(btn("hint", "Analyze", "target"));
  }
  const reaction = match.online?.events
    .filter((e) => e.type === "react")
    .at(-1);
  const status = online
    ? "<p>" +
      esc(match.connection) +
      (reaction
        ? " · " + esc(reaction.actor) + ": " + esc(reaction.reaction)
        : "") +
      "</p>"
    : "";
  return (
    '<section class="panel"><div class="panel-head"><span class="eyebrow">' +
    icon("settings") +
    " Match controls</span></div>" +
    '<div class="controls">' +
    controls.join("") +
    "</div>" +
    (reviewHint ? '<p role="status">' + esc(reviewHint) + "</p>" : "") +
    status +
    "</section>"
  );
}


function openMatchResult(): void {
  const s = match.state;

  if (!s.outcome || s.phase !== "finished") {
    return;
  }

  if (modal.open) {
    modal.close();
  }

  showResultModal({
    state: s,
    mode: match.mode,
    players: match.players,
    viewer: match.mode === "local" ? null : match.you,
    history: match.history,

    level:
      match.mode === "ai"
        ? match.level
        : undefined,

    matchTitle:
      match.mode === "local"
        ? "Local Two-Player"
        : match.mode === "ai"
          ? `${match.title === "Opening drill"
              ? "Opening Drill"
              : "AI Practice"} · Level ${match.level}`
          : match.title,

    onPlayAgain: () => {
      void command("rematch").catch((error) =>
        notify(
          error instanceof Error
            ? error.message
            : "Unable to start a rematch.",
        ),
      );
    },

    onReviewMatch: () => {
      // Keep the completed board visible for review.
    },

    onMainMenu: () => {
      go("modes");
    },
  });
}


function drawArena() {
  if (match.mode === "online" && match.connection === "reconnecting") {
    root.innerHTML =
      '<section class="panel"><h1>Reconnecting</h1><p>Checking your account and retrieving the latest board.</p><a class="action" href="#modes">Play modes</a></section>';
    return;
  }
  const s = match.state,
    actor = s.phase === "finished" ? null : actorToAct(s);
  const active =
    document.activeElement instanceof HTMLButtonElement &&
    document.activeElement.closest(".board")
      ? document.activeElement
      : null;
  const status = s.outcome
    ? s.outcome.winner
      ? match.players[s.outcome.winner] + " won"
      : "Match drawn"
    : s.controller
      ? match.players[s.controller] + " selects a board"
      : match.busy && match.mode === "ai"
        ? "AI is thinking"
        : match.mode === "local"
          ? actor + " to move"
          : match.myTurn
            ? "Your move"
            : "Opponent’s move";
  const label = s.outcome
    ? s.outcome.reason.replaceAll("_", " ")
    : s.controller
      ? "Positional Control"
      : s.forcedBoard === null
        ? match.history.length
          ? "Free choice"
          : "Free opening"
        : "Forced board " + coordinate(s.forcedBoard);
  root.innerHTML =
    '<header class="arena-head"><div><div class="eyebrow">' +
    icon("grid", 14) +
    " Match room</div>" +
    '<h1>Strategy arena<span class="title-dot">.</span></h1></div><a class="primary" href="#modes">' +
    icon("play", 15) +
    " New match</a></header>" +
    '<div class="arena-layout"><section class="play-panel" aria-label="Playing area"><div class="scorebar">' +
    competitor("X") +
    '<span class="versus">VS</span>' +
    competitor("O") +
    "</div>" +
    board(s, match.myTurn) +
    '<div class="board-caption"><span class="key"></span><strong aria-live="polite">' +
    esc(status) +
    "</strong><span>" +
    esc(label) +
    '</span></div></section><aside class="rail">' +
    overview(label) +
    moveLog() +
    controls() +
    '<a class="tutorial-link" href="#tutorial">' +
    icon("book") +
    " Learn Positional Control</a></aside></div>";
  if (active) {
    const candidates = [
      ...root.querySelectorAll<HTMLButtonElement>(
        ".board button:not(:disabled)",
      ),
    ];
    (
      candidates.find(
        (b) =>
          b.dataset.board === active.dataset.board &&
          b.dataset.cell === active.dataset.cell,
      ) ?? candidates[0]
    )?.focus({ preventScroll: true });
  }

  if (!s.outcome) {
    closeResultModal();
    seenOutcome = null;
    return;
  }

  const key = match.online
    ? match.online.id + "-" + s.outcome.reason
    : s.outcome;

  if (key !== seenOutcome) {
    closeResultModal();
    openMatchResult();
    seenOutcome = key;
  }

}
function settings() {
  root.innerHTML =
    '<header class="arena-head"><div><div class="eyebrow">Preferences</div><h1>Settings</h1></div></header>' +
    '<section class="panel settings"><h2>Arena appearance</h2><label>Theme <select id="theme"><option value="dark">Midnight</option>' +
    '<option value="light">Daylight</option></select></label><label><input type="checkbox" id="sound"> Move sounds</label>' +
    '<label><input type="checkbox" id="motion"> Board animations</label></section>';
  root.querySelector<HTMLSelectElement>("#theme")!.value = prefs.theme;
  root.querySelector<HTMLInputElement>("#sound")!.checked = prefs.sound;
  root.querySelector<HTMLInputElement>("#motion")!.checked = prefs.motion;
}
root.addEventListener("change", (event) => {
  if (route() !== "settings") return;
  const el = event.target;
  if (el instanceof HTMLSelectElement && el.id === "theme")
    assignPrefs({ theme: el.value as Preferences["theme"] });
  if (el instanceof HTMLInputElement && el.id === "sound")
    prefs.sound = el.checked;
  if (el instanceof HTMLInputElement && el.id === "motion")
    prefs.motion = el.checked;
  preferencesRevision++;
  applyPrefs();
  try {
    localStorage.setItem("tactix.settings", JSON.stringify(prefs));
  } catch {}
  void fetch("/api/me", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ preferences: prefs }),
  })
    .then((r) => {
      if (!r.ok && r.status !== 401)
        notify(
          "Saved on this device. Account preferences could not be updated.",
        );
    })
    .catch(() => {});
});
function restoreAccountPreferences(epoch: number) {
  const revision = preferencesRevision;
  void fetch("/api/me", { cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) return;
      const data = await response.json();
      if (epoch !== routeEpoch || revision !== preferencesRevision || !data.profile?.preferences) return;
      // Never overwrite an edit from this visit while a slow request is in flight.
      if (
        root.contains(document.activeElement) &&
        document.activeElement?.matches("input,select")
      )
        return;
      assignPrefs(data.profile.preferences);
      applyPrefs();
      settings();
    })
    .catch(() => {});
}
async function command(id: string) {
  switch (id) {
    case "undo":
      match.undo();
      break;
    case "redo":
      match.redo();
      break;
    case "restart":
      dialog(
        "Restart this match?",
        "This clears the current board and move history.",
        [
          { name: "Keep playing" },
          { name: "Restart", act: () => match.restart() },
        ],
      );
      break;
    case "resign":
      dialog("Resign this match?", "Your opponent will win by resignation.", [
        { name: "Keep playing" },
        { name: "Resign", act: () => void match.resign() },
      ]);
      break;
    case "draw":
      await match.offerDraw();
      break;
    case "accept":
      await match.respondDraw(true);
      break;
    case "decline":
      await match.respondDraw(false);
      break;
    case "rematch":
      await match.rematch();
      break;
    case "view-result":
      openMatchResult();
      break;
    case "sync":
      await match.retryOnline();
      break;
    case "spectators":
      if (match.online) await manageSpectators(match.online.id, notify);
      break;
    case "react":
      dialog("Send a reaction", "Choose a message for your opponent.", [
        { name: "Cancel" },
        ...["Good luck", "Nice move", "Well played", "Good game"].map(
          (name) => ({ name, act: () => void match.react(name) }),
        ),
      ]);
      break;
    case "hint":
      if (match.mode !== "online" && !match.state.outcome) {
        const action = chooseAction(match.state, 3, {
          budgetMs: 60,
          maxNodes: 800,
        });
        reviewHint =
          describe(action) + " · " + explainAction(match.state, action);
        drawArena();
      }
      break;
  }
}
root.addEventListener("click", (event) => {
  if (route() !== "arena" || !(event.target instanceof Element)) return;
  const action = boardAction(event.target);
  if (action) {
    beep();
    void match.act(action);
    return;
  }
  const id =
    event.target.closest<HTMLElement>("[data-command]")?.dataset.command;
  if (id)
    void command(id).catch((error) =>
      notify(
        error instanceof Error
          ? error.message
          : "Unable to complete this action.",
      ),
    );
});
document.addEventListener("keydown", navigateBoard);
function hub(page: string) {
  const dashboard = page === "dashboard";
  root.innerHTML =
    '<header class="arena-head"><div><div class="eyebrow">TACTIX</div><h1>' +
    (dashboard ? "Player dashboard" : "Every Move Matters.") +
    '</h1></div></header><div class="tx-layout">' +
    '<section class="panel"><h2>' +
    esc(match.title) +
    "</h2><p>Return to your board or start a match with a different opponent.</p>" +
    '<div class="controls"><a class="primary" href="#arena">Open arena</a><a class="action" href="#modes">Play modes</a></div></section>' +
    '<section class="panel"><h2>' +
    (dashboard ? "Your activity" : "Learn the rules") +
    '</h2><div class="controls">' +
    (dashboard
      ? '<a class="action" href="#profile">Statistics &amp; achievements</a><a class="action" href="#history">Match history</a>'
      : '<a class="action" href="#tutorial">Interactive tutorial</a><a class="action" href="#puzzles">Tactical puzzles</a>') +
    "</div></section></div>";
}
async function render() {
  const epoch = ++routeEpoch;
  cleanup?.();
  cleanup = undefined;
  closeResultModal();
  if (modal.open) modal.close();
  const page = route(),
    params = new URLSearchParams(location.hash.split("?")[1] || "");
  document.title =
    "TACTIX · " +
    (page === "arena"
      ? "Strategy Arena"
      : page[0].toUpperCase() + page.slice(1));
  document.querySelectorAll(".mainnav a").forEach((a) => {
    if (a.getAttribute("href") === "#" + page)
      a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  if (page === "arena") {
    drawArena();
    return;
  }
  if (page === "puzzles" || page === "tutorial") {
    cleanup = practice(root, page, params);
    return;
  }
  if (page === "settings") {
    settings();
    restoreAccountPreferences(epoch);
    return;
  }
  if (page === "home") {
    hub(page);
    return;
  }
  if (page === "analysis" && record) {
    cleanup = replay(root, record);
    return;
  }
  if (page === "watch" || page === "spectate") {
    const done = await watchGame(root, params.get("token") ?? "");
    if (epoch === routeEpoch) cleanup = done || undefined;
    else done?.();
    return;
  }
  // Ignore late community responses after the user has navigated away.
  const current = () => epoch === routeEpoch;
  const ctx = {
    go(page: string) { if (current()) go(page); },
    icon,
    notify(message: string) { if (current()) notify(message); },
    signedOut() { if (current()) signedOut(); },
    startLocal(mode: "local" | "ai", level: number, minutes: number) {
      if (!current()) return;
      match.start(mode, level, minutes);
      go("arena");
    },
    openOnline(snapshot: Snapshot) {
      if (!current()) return;
      match.openOnline(snapshot);
      go("arena");
    },
    openReplay(r: Parameters<typeof replay>[1]) {
      if (!current()) return;
      record = r;
      go("analysis");
    },
  };
  const aliases: Record<string, string> = {
    analysis: "history",
    tiers: "leaderboard",
  };
  const done = await communityView(aliases[page] ?? page, root, ctx);
  if (epoch === routeEpoch) cleanup = done || undefined;
  else done?.();
}
function updatePage() {
  const expectedEpoch = routeEpoch + 1;
  void render().catch((error) => {
    if (expectedEpoch !== routeEpoch) return;
    root.innerHTML =
      '<section class="panel"><h2>Unable to open this screen</h2><p role="alert"></p><a class="action" href="#arena">Back to arena</a></section>';
    root.querySelector("p")!.textContent =
      error instanceof Error ? error.message : "Try opening it again.";
  });
}
document.querySelector(".skip-link")?.addEventListener("click", (e) => {
  e.preventDefault();
  root.focus();
});
document
  .querySelectorAll<HTMLElement>("[data-icon]")
  .forEach((el) => (el.innerHTML = icon(el.dataset.icon!, 20)));
window.addEventListener("hashchange", () => {
  updatePage();
  window.scrollTo(0, 0);
});
setInterval(() => {
  if (route() === "arena")
    root
      .querySelectorAll<HTMLElement>("[data-clock]")
      .forEach(
        (el) => (el.textContent = clockText(el.dataset.clock as Player)),
      );
}, 250);
if ("serviceWorker" in navigator)
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
updatePage();
