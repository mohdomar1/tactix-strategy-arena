
/**
 * Authentication-aware training progress synchronization.
 *
 * Guest and offline progress is managed by practice.ts.
 * The server remains responsible for authorization.
 */

export interface TrainingApi {
  loadCompleted(): Promise<string[]>;
  recordCompleted(ids: readonly string[]): Promise<void>;
}

type Fetcher = typeof fetch;

/**
 * Creates a training API client for one practice view.
 */
export function createTrainingApi(
  signal: AbortSignal,
  fetcher: Fetcher = fetch,
): TrainingApi {
  /**
   * Checks the existing server identity endpoint.
   *
   * Missing, invalid or unavailable identity information
   * prevents protected training requests.
   */
  async function isAuthenticated(): Promise<boolean> {
    if (signal.aborted) return false;

    try {
      const response = await fetcher("/auth/info", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        signal,
      });

      if (!response.ok || signal.aborted) return false;

      const identity = await response.json();

      return (
        !signal.aborted &&
        typeof identity?.userId === "string" &&
        identity.userId.trim().length > 0
      );
    } catch {
      return false;
    }
  }

  /**
   * Retrieves completed activities for authenticated users.
   * Guests and unavailable sessions return an empty array.
   */
  async function loadCompleted(): Promise<string[]> {
    if (!(await isAuthenticated()) || signal.aborted) {
      return [];
    }

    try {
      const response = await fetcher("/api/training", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        signal,
      });

      if (!response.ok || signal.aborted) return [];

      const data = await response.json();

      if (signal.aborted || !Array.isArray(data?.completed)) {
        return [];
      }

      return data.completed.filter(
        (id: unknown): id is string => typeof id === "string",
      );
    } catch {
      return [];
    }
  }

  /**
   * Synchronizes completed activities with the server.
   * Local progress must already be saved by the caller.
   */
  async function recordCompleted(
    ids: readonly string[],
  ): Promise<void> {
    if (ids.length === 0 || signal.aborted) return;

    if (!(await isAuthenticated()) || signal.aborted) {
      return;
    }

    try {
      for (const id of ids) {
        if (signal.aborted) return;

        const response = await fetcher("/api/training", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ id }),
          signal,
        });

        if (!response.ok || signal.aborted) return;
      }
    } catch {
      /* Local progress remains available. */
    }
  }

  return {
    loadCompleted,
    recordCompleted,
  };
}
