
import {
  resolveTrainingIdentity,
  sameTrainingAccount,
} from "./training-identity.js";

import {
  isTrainingId,
  normalizeTrainingIds,
  type TrainingAccount,
} from "./training-progress.js";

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

// ============================================================
// Account-aware training API — Version 2
// ============================================================

export type TrainingApiFailureReason =
  | "aborted"
  | "network"
  | "identity-unavailable"
  | "unauthenticated"
  | "account-changed"
  | "rate-limited"
  | "http"
  | "invalid-response"
  | "invalid-item"
  | "not-acknowledged";

export type TrainingApiResult =
  | {
      ok: true;
      status: number;
      completed: string[];
    }
  | {
      ok: false;
      reason: TrainingApiFailureReason;
      status?: number;
      retryAfter?: string;
    };

export interface AccountTrainingApi {
  loadCompleted(
    account: TrainingAccount,
  ): Promise<TrainingApiResult>;

  recordCompleted(
    account: TrainingAccount,
    id: string,
  ): Promise<TrainingApiResult>;
}

/**
 * Creates an account-bound training API.
 *
 * Unlike the legacy API, this implementation returns
 * explicit success and failure results.
 *
 * The caller controls the request lifecycle.
 */
export function createAccountTrainingApi(
  signal: AbortSignal,
  fetcher: Fetcher = fetch,
): AccountTrainingApi {
  function failure(
    reason: TrainingApiFailureReason,
    status?: number,
  ): TrainingApiResult {
    return {
      ok: false,
      reason,
      ...(status !== undefined ? { status } : {}),
    };
  }

  /**
   * Verify identity and bind the request to the
   * intended authenticated account.
   */
  async function request(
    account: TrainingAccount,
    method: "GET" | "POST",
    id?: string,
  ): Promise<TrainingApiResult> {
    if (signal.aborted) {
      return failure("aborted");
    }

    if (method === "POST" && !isTrainingId(id)) {
      return failure("invalid-item");
    }

    const identity = await resolveTrainingIdentity(
      signal,
      fetcher,
    );

    if (signal.aborted) {
      return failure("aborted");
    }

    if (identity.kind === "unknown") {
      if (identity.reason === "aborted") {
        return failure("aborted");
      }

      if (identity.reason === "network") {
        return failure("network");
      }

      return failure("identity-unavailable");
    }

    if (identity.kind === "guest") {
      return failure("unauthenticated");
    }

    if (
      !sameTrainingAccount(
        identity.account,
        account,
      )
    ) {
      return failure("account-changed");
    }

    let response: Response;

    try {
      const headers: Record<string, string> = {
        "X-Training-User": encodeURIComponent(
          account.userId,
        ),
      };

      if (method === "POST") {
        headers["Content-Type"] = "application/json";
      }

      response = await fetcher("/api/training", {
        method,
        credentials: "same-origin",
        cache: "no-store",
        headers,
        signal,

        ...(method === "POST"
          ? {
              body: JSON.stringify({ id }),
            }
          : {}),
      });
    } catch {
      return failure(
        signal.aborted ? "aborted" : "network",
      );
    }

    if (signal.aborted) {
      return failure("aborted");
    }

    if (response.status === 401) {
      return failure(
        "unauthenticated",
        response.status,
      );
    }

    if (response.status === 409) {
      return failure(
        "account-changed",
        response.status,
      );
    }

    if (response.status === 429) {
      const retryAfter =
        response.headers.get("Retry-After");

      return {
        ok: false,
        reason: "rate-limited",
        status: response.status,
        ...(retryAfter !== null
          ? { retryAfter }
          : {}),
      };
    }

    if (!response.ok) {
      return failure(
        "http",
        response.status,
      );
    }

    let data: unknown;

    try {
      data = await response.json();
    } catch {
      return failure(
        signal.aborted
          ? "aborted"
          : "invalid-response",
        response.status,
      );
    }

    if (signal.aborted) {
      return failure("aborted");
    }

    if (
      !data ||
      typeof data !== "object" ||
      !("completed" in data) ||
      !Array.isArray(data.completed) ||
      !data.completed.every(isTrainingId)
    ) {
      return failure(
        "invalid-response",
        response.status,
      );
    }

    const completed = normalizeTrainingIds(
      data.completed,
    );

    /**
     * HTTP 200 alone does not prove that the
     * submitted completion was actually stored.
     */
    if (
      method === "POST" &&
      id !== undefined &&
      !completed.includes(id)
    ) {
      return failure(
        "not-acknowledged",
        response.status,
      );
    }

    return {
      ok: true,
      status: response.status,
      completed,
    };
  }

  async function loadCompleted(
    account: TrainingAccount,
  ): Promise<TrainingApiResult> {
    return request(account, "GET");
  }

  async function recordCompleted(
    account: TrainingAccount,
    id: string,
  ): Promise<TrainingApiResult> {
    return request(account, "POST", id);
  }

  return {
    loadCompleted,
    recordCompleted,
  };
}
