import { chooseAction } from "../shared/ai.js";
import type { State } from "../shared/engine.js";
self.onmessage = (event: MessageEvent<{ state: State; level: number }>) => {
  try {
    self.postMessage({
      action: chooseAction(event.data.state, event.data.level),
    });
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : "AI move unavailable.",
    });
  }
};
