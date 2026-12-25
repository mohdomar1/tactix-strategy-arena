
import type {
  TrainingAccount,
  TrainingIdentity,
} from "./training-progress.js";

/**
 * Reasons why authentication identity could not be
 * reliably determined.
 */
export type IdentityFailureReason =
  | "aborted"
  | "network"
  | "http"
  | "invalid";

/**
 * Explicit training authentication states.
 *
 * An unavailable identity is not equivalent
 * to a confirmed guest identity.
 */
export type TrainingIdentityState =
  | {
      kind: "guest";
      identity: TrainingIdentity & {
        userId: null;
      };
    }
  | {
      kind: "account";
      account: TrainingAccount;
    }
  | {
      kind: "unknown";
      reason: IdentityFailureReason;
    };

type Fetcher = typeof fetch;

/**
 * Parse and validate the identity returned by
 * the existing authentication endpoint.
 */
export function parseTrainingIdentity(
  value: unknown,
): TrainingIdentityState {
  if (!value || typeof value !== "object") {
    return {
      kind: "unknown",
      reason: "invalid",
    };
  }

  if (
    !("provider" in value) ||
    !("userId" in value)
  ) {
    return {
      kind: "unknown",
      reason: "invalid",
    };
  }

  const provider = value.provider;
  const userId = value.userId;

  if (
    provider !== "local" &&
    provider !== "sites"
  ) {
    return {
      kind: "unknown",
      reason: "invalid",
    };
  }

  if (userId === null) {
    return {
      kind: "guest",
      identity: {
        provider,
        userId: null,
      },
    };
  }

  if (
    typeof userId !== "string" ||
    userId.trim().length === 0
  ) {
    return {
      kind: "unknown",
      reason: "invalid",
    };
  }

  return {
    kind: "account",
    account: {
      provider,
      userId,
    },
  };
}

/**
 * Retrieve the current identity directly from
 * the server without using cached responses.
 */
export async function resolveTrainingIdentity(
  signal: AbortSignal,
  fetcher: Fetcher = fetch,
): Promise<TrainingIdentityState> {
  if (signal.aborted) {
    return {
      kind: "unknown",
      reason: "aborted",
    };
  }

  let response: Response;

  try {
    response = await fetcher("/auth/info", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
  } catch {
    return {
      kind: "unknown",
      reason: signal.aborted
        ? "aborted"
        : "network",
    };
  }

  if (signal.aborted) {
    return {
      kind: "unknown",
      reason: "aborted",
    };
  }

  if (!response.ok) {
    return {
      kind: "unknown",
      reason: "http",
    };
  }

  let data: unknown;

  try {
    data = await response.json();
  } catch {
    return {
      kind: "unknown",
      reason: signal.aborted
        ? "aborted"
        : "invalid",
    };
  }

  if (signal.aborted) {
    return {
      kind: "unknown",
      reason: "aborted",
    };
  }

  return parseTrainingIdentity(data);
}

/**
 * Compare two authenticated account identities.
 *
 * Both provider and user identifier must match.
 */
export function sameTrainingAccount(
  first: TrainingAccount,
  second: TrainingAccount,
): boolean {
  return (
    first.provider === second.provider &&
    first.userId === second.userId
  );
}
