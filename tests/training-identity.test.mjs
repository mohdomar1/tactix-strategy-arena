
import test from "node:test";
import assert from "node:assert/strict";

import {
  parseTrainingIdentity,
  resolveTrainingIdentity,
  sameTrainingAccount,
} from "../dist-lib/client/training-identity.js";

// ============================================================
// Test fixtures
// ============================================================

const accountA = {
  provider: "local",
  userId: "account-a",
};

const accountB = {
  provider: "local",
  userId: "account-b",
};

const hostedAccountA = {
  provider: "sites",
  userId: "account-a",
};

const invalid = {
  kind: "unknown",
  reason: "invalid",
};

const aborted = {
  kind: "unknown",
  reason: "aborted",
};

function response(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

function fixture() {
  const controller = new AbortController();

  return {
    controller,
    signal: controller.signal,
  };
}

// ============================================================
// Valid identity parsing — TI-001 to TI-004
// ============================================================

test("TI-001 parses a confirmed local guest", () => {
  assert.deepEqual(
    parseTrainingIdentity({
      provider: "local",
      userId: null,
    }),
    {
      kind: "guest",
      identity: {
        provider: "local",
        userId: null,
      },
    },
  );
});

test("TI-002 parses a confirmed Sites guest", () => {
  assert.deepEqual(
    parseTrainingIdentity({
      provider: "sites",
      userId: null,
    }),
    {
      kind: "guest",
      identity: {
        provider: "sites",
        userId: null,
      },
    },
  );
});

test("TI-003 parses an authenticated local account", () => {
  assert.deepEqual(
    parseTrainingIdentity(accountA),
    {
      kind: "account",
      account: accountA,
    },
  );
});

test("TI-004 parses an authenticated Sites account", () => {
  assert.deepEqual(
    parseTrainingIdentity(hostedAccountA),
    {
      kind: "account",
      account: hostedAccountA,
    },
  );
});

// ============================================================
// Invalid identity parsing — TI-005 to TI-010
// ============================================================

test("TI-005 rejects null and non-object identities", () => {
  for (const value of [
    null,
    undefined,
    "",
    "account-a",
    123,
    true,
  ]) {
    assert.deepEqual(
      parseTrainingIdentity(value),
      invalid,
    );
  }
});

test("TI-006 rejects missing identity fields", () => {
  for (const value of [
    {},
    [],
    { provider: "local" },
    { userId: "account-a" },
    { provider: "sites" },
  ]) {
    assert.deepEqual(
      parseTrainingIdentity(value),
      invalid,
    );
  }
});

test("TI-007 rejects unsupported providers", () => {
  for (const provider of [
    "unknown",
    "",
    null,
    123,
    "LOCAL",
  ]) {
    assert.deepEqual(
      parseTrainingIdentity({
        provider,
        userId: "account-a",
      }),
      invalid,
    );
  }
});

test("TI-008 rejects invalid user identifier types", () => {
  for (const userId of [
    123,
    true,
    {},
    [],
    undefined,
  ]) {
    assert.deepEqual(
      parseTrainingIdentity({
        provider: "local",
        userId,
      }),
      invalid,
    );
  }
});

test("TI-009 rejects empty or whitespace-only identifiers", () => {
  for (const userId of [
    "",
    " ",
    "   ",
    "\t",
    "\n",
  ]) {
    assert.deepEqual(
      parseTrainingIdentity({
        provider: "local",
        userId,
      }),
      invalid,
    );
  }
});

test("TI-010 preserves the original account identifier", () => {
  const identity = {
    provider: "local",
    userId: " Account-A ",
  };

  assert.deepEqual(
    parseTrainingIdentity(identity),
    {
      kind: "account",
      account: identity,
    },
  );
});

// ============================================================
// Authentication endpoint — TI-011 to TI-013
// ============================================================

test("TI-011 requests the correct authentication endpoint", async () => {
  const { signal } = fixture();

  const calls = [];

  const result = await resolveTrainingIdentity(
    signal,
    async (url, options) => {
      calls.push({ url, options });

      return response(accountA);
    },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/auth/info");

  assert.equal(calls[0].options.method, "GET");

  assert.equal(
    calls[0].options.credentials,
    "same-origin",
  );

  assert.equal(
    calls[0].options.cache,
    "no-store",
  );

  assert.equal(calls[0].options.signal, signal);

  assert.deepEqual(result, {
    kind: "account",
    account: accountA,
  });
});

test("TI-012 resolves a confirmed guest response", async () => {
  const { signal } = fixture();

  const result = await resolveTrainingIdentity(
    signal,
    async () =>
      response({
        provider: "local",
        userId: null,
      }),
  );

  assert.deepEqual(result, {
    kind: "guest",
    identity: {
      provider: "local",
      userId: null,
    },
  });
});

test("TI-013 resolves an authenticated Sites response", async () => {
  const { signal } = fixture();

  const result = await resolveTrainingIdentity(
    signal,
    async () => response(hostedAccountA),
  );

  assert.deepEqual(result, {
    kind: "account",
    account: hostedAccountA,
  });
});

// ============================================================
// Network and response failures — TI-014 to TI-017
// ============================================================

test("TI-014 distinguishes network failure from guest identity", async () => {
  const { signal } = fixture();

  const result = await resolveTrainingIdentity(
    signal,
    async () => {
      throw new Error("Network unavailable");
    },
  );

  assert.deepEqual(result, {
    kind: "unknown",
    reason: "network",
  });
});

test("TI-015 handles unsuccessful HTTP responses", async () => {
  for (const status of [401, 403, 429, 500, 503]) {
    const { signal } = fixture();

    const result = await resolveTrainingIdentity(
      signal,
      async () =>
        response(
          {
            provider: "local",
            userId: null,
          },
          status,
        ),
    );

    assert.deepEqual(result, {
      kind: "unknown",
      reason: "http",
    });
  }
});

test("TI-016 handles malformed authentication JSON", async () => {
  const { signal } = fixture();

  const result = await resolveTrainingIdentity(
    signal,
    async () =>
      new Response("{invalid-json", {
        status: 200,
      }),
  );

  assert.deepEqual(result, invalid);
});

test("TI-017 rejects malformed successful identity responses", async () => {
  const { signal } = fixture();

  const result = await resolveTrainingIdentity(
    signal,
    async () =>
      response({
        provider: "unknown",
        userId: "account-a",
      }),
  );

  assert.deepEqual(result, invalid);
});

// ============================================================
// Request cancellation — TI-018 to TI-022
// ============================================================

test("TI-018 skips requests when already aborted", async () => {
  const { controller, signal } = fixture();

  let calls = 0;

  controller.abort();

  const result = await resolveTrainingIdentity(
    signal,
    async () => {
      calls++;

      return response(accountA);
    },
  );

  assert.equal(calls, 0);
  assert.deepEqual(result, aborted);
});

test("TI-019 handles cancellation during a rejected request", async () => {
  const { controller, signal } = fixture();

  const result = await resolveTrainingIdentity(
    signal,
    async () => {
      controller.abort();

      throw new Error("Request canceled");
    },
  );

  assert.deepEqual(result, aborted);
});

test("TI-020 ignores a response received after cancellation", async () => {
  const { controller, signal } = fixture();

  const result = await resolveTrainingIdentity(
    signal,
    async () => {
      controller.abort();

      return response(accountA);
    },
  );

  assert.deepEqual(result, aborted);
});

test("TI-021 handles cancellation during JSON parsing", async () => {
  const { controller, signal } = fixture();

  const result = await resolveTrainingIdentity(
    signal,
    async () => ({
      ok: true,

      async json() {
        controller.abort();

        return accountA;
      },
    }),
  );

  assert.deepEqual(result, aborted);
});

test("TI-022 handles canceled and rejected JSON parsing", async () => {
  const { controller, signal } = fixture();

  const result = await resolveTrainingIdentity(
    signal,
    async () => ({
      ok: true,

      async json() {
        controller.abort();

        throw new Error("Parsing canceled");
      },
    }),
  );

  assert.deepEqual(result, aborted);
});

// ============================================================
// Account comparison — TI-023 to TI-025
// ============================================================

test("TI-023 recognizes identical account identities", () => {
  assert.equal(
    sameTrainingAccount(accountA, {
      ...accountA,
    }),
    true,
  );
});

test("TI-024 distinguishes different accounts", () => {
  assert.equal(
    sameTrainingAccount(accountA, accountB),
    false,
  );
});

test("TI-025 distinguishes authentication providers", () => {
  assert.equal(
    sameTrainingAccount(accountA, hostedAccountA),
    false,
  );
});

// ============================================================
// Fresh authentication checks — TI-026 to TI-027
// ============================================================

test("TI-026 detects sequential account switching", async () => {
  const { signal } = fixture();

  let current = accountA;
  let calls = 0;

  const fetcher = async () => {
    calls++;

    return response(current);
  };

  const first = await resolveTrainingIdentity(
    signal,
    fetcher,
  );

  current = accountB;

  const second = await resolveTrainingIdentity(
    signal,
    fetcher,
  );

  assert.equal(calls, 2);

  assert.deepEqual(first, {
    kind: "account",
    account: accountA,
  });

  assert.deepEqual(second, {
    kind: "account",
    account: accountB,
  });
});

test("TI-027 detects sign-out without reusing stale identity", async () => {
  const { signal } = fixture();

  let current = accountA;

  const fetcher = async () => response(current);

  const first = await resolveTrainingIdentity(
    signal,
    fetcher,
  );

  current = {
    provider: "local",
    userId: null,
  };

  const second = await resolveTrainingIdentity(
    signal,
    fetcher,
  );

  assert.deepEqual(first, {
    kind: "account",
    account: accountA,
  });

  assert.deepEqual(second, {
    kind: "guest",
    identity: {
      provider: "local",
      userId: null,
    },
  });
});
