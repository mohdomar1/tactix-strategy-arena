import { board, esc } from "./board.js";
import { actorToAct } from "../shared/engine.js";
export async function manageSpectators(
  id: string,
  notify: (s: string) => void,
) {
  const modal = document.createElement("dialog");
  modal.innerHTML =
    '<h2>Spectator access</h2><p>Anyone with this link and access to TACTIX can watch the board. Either player can revoke it.</p><div class="controls"><button class="action" data-enable>Create link</button><button class="action" data-revoke>Revoke link</button><button class="action" data-close>Close</button></div><div class="result"></div>';
  document.body.append(modal);
  modal.onclose = () => modal.remove();
  modal.showModal();
  modal.addEventListener("click", async (e) => {
    const el = e.target;
    if (!(el instanceof HTMLButtonElement)) return;
    if (el.hasAttribute("data-close")) {
      modal.close();
      return;
    }
    el.disabled = true;
    try {
      const enable = el.hasAttribute("data-enable");
      const response = await fetch(
        "/api/matches/" + encodeURIComponent(id) + "/spectators",
        {
          method: enable ? "POST" : "DELETE",
          headers: { "Content-Type": "application/json" },
          body: enable ? "{}" : undefined,
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (enable) {
        const input = document.createElement("input");
        input.value =
          location.origin +
          location.pathname +
          "#watch?token=" +
          encodeURIComponent(data.token);
        input.readOnly = true;
        input.setAttribute("aria-label", "Spectator link");
        modal.querySelector(".result")!.replaceChildren(input);
        input.select();
      } else {
        modal.close();
        notify("Spectator link revoked.");
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : "Request failed.");
    } finally {
      el.disabled = false;
    }
  });
}
export function watchGame(root: HTMLElement, token: string) {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  root.innerHTML = '<h1>Spectator view</h1><p role="status">Loading board…</p>';
  async function load() {
    try {
      const result = await fetch("/api/watch/" + encodeURIComponent(token), {
        cache: "no-store",
        signal: stop.signal,
      });
      const data = await result.json();
      if (stop.signal.aborted) return;
      if (!result.ok) {
        root.innerHTML =
          '<h1>Spectator view</h1><p role="status">' + esc(data.error) + "</p>";
        return;
      }
      const state = data.state;
      root.innerHTML =
        '<header class="arena-head"><div><div class="eyebrow">Read-only</div><h1>Spectator view</h1></div></header><section class="play-panel"><div class="board-caption"><strong>' +
        esc(data.names.X) +
        " × " +
        esc(data.names.O) +
        "</strong><span>" +
        esc(
          state.outcome
            ? state.outcome.reason
            : actorToAct(state) +
                (state.controller ? " selects a board" : " to move"),
        ) +
        "</span></div>" +
        board(state, false) +
        "</section>";
      if (state.outcome) return;
    } catch {
      if (stop.signal.aborted) return;
      root.innerHTML =
        '<h1>Spectator view</h1><p role="status">Reconnecting…</p>';
    }
    if (!stop.signal.aborted) timer = setTimeout(load, 2000);
  }
  void load();
  return () => {
    stop.abort();
    clearTimeout(timer);
  };
}
