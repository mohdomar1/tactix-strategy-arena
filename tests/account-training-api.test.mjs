
import test from "node:test";
import assert from "node:assert/strict";

import {
  createAccountTrainingApi,
} from "../dist-lib/client/training-api.js";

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

const sitesAccount = {
  provider: "sites",
  userId: "account-a",
};

const guest = {
  provider: "local",
  userId: null,
};

const item = "lesson:opening";

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
  });
}

function success(completed, status = 200) {
  return {
    ok: true,
    status,
    completed,
  };
}

function failure(reason, status) {
  return {
    ok: false,
    reason,
    ...(status !== undefined ? { status } : {}),
  };
}

function fixture(...steps) {
  const controller = new AbortController();
  const calls = [];
  const remaining = [...steps];

  const fetcher = async (url, options) => {
    calls.push({ url, options });

    if (!remaining.length) {
      throw new Error("Unexpected request.");
    }

    const next = remaining.shift();

    if (typeof next === "function") {
      return next(url, options);
    }

    return next;
  };

  const api = createAccountTrainingApi(
    controller.signal,
    fetcher,
  );

  function verifyCalls(count) {
    assert.equal(calls.length, count);
    assert.equal(remaining.length, 0);
  }

  return {
    controller,
    calls,
    api,
    verifyCalls,
  };
}

// ============================================================
// Successful requests — ATA-001 to ATA-006
// ============================================================

test("ATA-001 loads confirmed account completions", async () => {
  const f = fixture(
    json(accountA),
    json({ completed: [item] }),
  );

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    success([item]),
  );

  f.verifyCalls(2);
});

test("ATA-002 accepts a valid empty completion list", async () => {
  const f = fixture(
    json(accountA),
    json({ completed: [] }),
  );

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    success([]),
  );

  f.verifyCalls(2);
});

test("ATA-003 records and acknowledges a completion", async () => {
  const f = fixture(
    json(accountA),
    json({ completed: [item] }),
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    success([item]),
  );

  f.verifyCalls(2);
});

test("ATA-004 uses account-bound GET configuration", async () => {
  const f = fixture(
    json(accountA),
    json({ completed: [] }),
  );

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    success([]),
  );

  f.verifyCalls(2);

  assert.equal(f.calls[0].url, "/auth/info");
  assert.equal(f.calls[1].url, "/api/training");

  const options = f.calls[1].options;

  assert.equal(options.method, "GET");
  assert.equal(options.credentials, "same-origin");
  assert.equal(options.cache, "no-store");

  assert.equal(
    options.signal,
    f.controller.signal,
  );

  assert.equal(
    options.headers["X-Training-User"],
    encodeURIComponent(accountA.userId),
  );

  assert.equal(options.body, undefined);
});

test("ATA-005 uses account-bound POST configuration", async () => {
  const f = fixture(
    json(accountA),
    json({ completed: [item] }),
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    success([item]),
  );

  f.verifyCalls(2);

  assert.equal(f.calls[0].url, "/auth/info");
  assert.equal(f.calls[1].url, "/api/training");

  const options = f.calls[1].options;

  assert.equal(options.method, "POST");
  assert.equal(options.credentials, "same-origin");
  assert.equal(options.cache, "no-store");

  assert.equal(
    options.signal,
    f.controller.signal,
  );

  assert.equal(
    options.headers["X-Training-User"],
    encodeURIComponent(accountA.userId),
  );

  assert.equal(
    options.headers["Content-Type"],
    "application/json",
  );

  assert.deepEqual(
    JSON.parse(options.body),
    { id: item },
  );
});

test("ATA-006 correctly encodes account identifiers", async () => {
  const account = {
    provider: "local",
    userId: "account:a/b@example.com",
  };

  const f = fixture(
    json(account),
    json({ completed: [item] }),
  );

  assert.deepEqual(
    await f.api.recordCompleted(account, item),
    success([item]),
  );

  f.verifyCalls(2);

  assert.equal(
    f.calls[1].options.headers["X-Training-User"],
    encodeURIComponent(account.userId),
  );
});

// ============================================================
// Identity and isolation — ATA-007 to ATA-013
// ============================================================

test("ATA-007 confirmed guest cannot load account progress", async () => {
  const f = fixture(json(guest));

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    failure("unauthenticated"),
  );

  f.verifyCalls(1);
});

test("ATA-008 confirmed guest cannot submit account progress", async () => {
  const f = fixture(json(guest));

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    failure("unauthenticated"),
  );

  f.verifyCalls(1);
});

test("ATA-009 mismatched identity prevents protected GET", async () => {
  const f = fixture(json(accountB));

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    failure("account-changed"),
  );

  f.verifyCalls(1);
});

test("ATA-010 mismatched identity prevents protected POST", async () => {
  const f = fixture(json(accountB));

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    failure("account-changed"),
  );

  f.verifyCalls(1);
});

test("ATA-011 authentication provider mismatch is rejected", async () => {
  const f = fixture(json(sitesAccount));

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    failure("account-changed"),
  );

  f.verifyCalls(1);
});

test("ATA-012 authenticated Sites account is supported", async () => {
  const f = fixture(
    json(sitesAccount),
    json({ completed: [item] }),
  );

  assert.deepEqual(
    await f.api.recordCompleted(sitesAccount, item),
    success([item]),
  );

  f.verifyCalls(2);

  assert.equal(
    f.calls[1].options.headers["X-Training-User"],
    encodeURIComponent(sitesAccount.userId),
  );
});

test("ATA-013 invalid or unavailable identity prevents protected requests", async () => {
  for (const response of [
    json({}),
    json({ userId: "account-a" }),
    json({ provider: "unknown", userId: "account-a" }),
    json({}, 503),
    new Response("{broken", { status: 200 }),
  ]) {
    const f = fixture(response);

    assert.deepEqual(
      await f.api.loadCompleted(accountA),
      failure("identity-unavailable"),
    );

    f.verifyCalls(1);
  }
});

// ============================================================
// HTTP failures — ATA-014 to ATA-019
// ============================================================

test("ATA-014 handles expired authentication during GET", async () => {
  const f = fixture(
    json(accountA),
    json({ error: "Sign in required." }, 401),
  );

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    failure("unauthenticated", 401),
  );

  f.verifyCalls(2);
});

test("ATA-015 handles expired authentication during POST", async () => {
  const f = fixture(
    json(accountA),
    json({ error: "Sign in required." }, 401),
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    failure("unauthenticated", 401),
  );

  f.verifyCalls(2);
});

test("ATA-016 handles server account conflict during GET", async () => {
  const f = fixture(
    json(accountA),
    json({ error: "Training account has changed." }, 409),
  );

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    failure("account-changed", 409),
  );

  f.verifyCalls(2);
});

test("ATA-017 handles server account conflict during POST", async () => {
  const f = fixture(
    json(accountA),
    json({ error: "Training account has changed." }, 409),
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    failure("account-changed", 409),
  );

  f.verifyCalls(2);
});

test("ATA-018 preserves rate-limit Retry-After information", async () => {
  const f = fixture(
    json(accountA),
    json(
      { error: "Too many requests." },
      429,
      { "Retry-After": "60" },
    ),
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    {
      ok: false,
      reason: "rate-limited",
      status: 429,
      retryAfter: "60",
    },
  );

  f.verifyCalls(2);
});

test("ATA-019 handles missing Retry-After and other HTTP failures", async () => {
  const limited = fixture(
    json(accountA),
    json({}, 429),
  );

  assert.deepEqual(
    await limited.api.recordCompleted(accountA, item),
    failure("rate-limited", 429),
  );

  limited.verifyCalls(2);

  for (const status of [400, 403, 404, 413, 500, 503]) {
    const f = fixture(
      json(accountA),
      json({}, status),
    );

    assert.deepEqual(
      await f.api.recordCompleted(accountA, item),
      failure("http", status),
    );

    f.verifyCalls(2);
  }
});

// ============================================================
// Validation and acknowledgment — ATA-020 to ATA-025
// ============================================================

test("ATA-020 rejects malformed completion JSON", async () => {
  const f = fixture(
    json(accountA),
    new Response("{invalid-json", { status: 200 }),
  );

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    failure("invalid-response", 200),
  );

  f.verifyCalls(2);
});

test("ATA-021 rejects invalid completion response structures", async () => {
  for (const data of [
    null,
    {},
    [],
    { completed: null },
    { completed: "lesson:opening" },
    { completed: {} },
  ]) {
    const f = fixture(
      json(accountA),
      json(data),
    );

    assert.deepEqual(
      await f.api.loadCompleted(accountA),
      failure("invalid-response", 200),
    );

    f.verifyCalls(2);
  }
});

test("ATA-022 rejects completion lists containing invalid identifiers", async () => {
  for (const invalid of [
    "",
    " ",
    123,
    null,
    "../invalid",
    "a".repeat(81),
  ]) {
    const f = fixture(
      json(accountA),
      json({
        completed: [item, invalid],
      }),
    );

    assert.deepEqual(
      await f.api.loadCompleted(accountA),
      failure("invalid-response", 200),
    );

    f.verifyCalls(2);
  }
});

test("ATA-023 normalizes and deduplicates confirmed completions", async () => {
  const f = fixture(
    json(accountA),
    json({
      completed: [
        "puzzle:example",
        item,
        "lesson:claim",
        item,
      ],
    }),
  );

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    success([
      "lesson:claim",
      item,
      "puzzle:example",
    ]),
  );

  f.verifyCalls(2);
});

test("ATA-024 HTTP 200 without submitted ID is not an acknowledgment", async () => {
  for (const completed of [
    [],
    ["lesson:claim"],
  ]) {
    const f = fixture(
      json(accountA),
      json({ completed }),
    );

    assert.deepEqual(
      await f.api.recordCompleted(accountA, item),
      failure("not-acknowledged", 200),
    );

    f.verifyCalls(2);
  }
});

test("ATA-025 invalid completion identifiers prevent all requests", async () => {
  for (const id of [
    "",
    " ",
    123,
    null,
    undefined,
    "../invalid",
    "a".repeat(81),
  ]) {
    const f = fixture();

    assert.deepEqual(
      await f.api.recordCompleted(accountA, id),
      failure("invalid-item"),
    );

    f.verifyCalls(0);
  }
});

// ============================================================
// Network failures and cancellation — ATA-026 to ATA-033
// ============================================================

test("ATA-026 handles network failure during identity resolution", async () => {
  const f = fixture(() => {
    throw new Error("Offline.");
  });

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    failure("network"),
  );

  f.verifyCalls(1);
});

test("ATA-027 handles protected GET network failure", async () => {
  const f = fixture(
    json(accountA),
    () => {
      throw new Error("Network disconnected.");
    },
  );

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    failure("network"),
  );

  f.verifyCalls(2);
});

test("ATA-028 handles protected POST network failure", async () => {
  const f = fixture(
    json(accountA),
    () => {
      throw new Error("Network disconnected.");
    },
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    failure("network"),
  );

  f.verifyCalls(2);
});

test("ATA-029 already aborted API skips all requests", async () => {
  const f = fixture();

  f.controller.abort();

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    failure("aborted"),
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    failure("aborted"),
  );

  f.verifyCalls(0);
});

test("ATA-030 cancellation during identity prevents protected requests", async () => {
  const f = fixture(() => {
    f.controller.abort();

    return json(accountA);
  });

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    failure("aborted"),
  );

  f.verifyCalls(1);
});

test("ATA-031 cancellation during protected request rejection is reported", async () => {
  const f = fixture(
    json(accountA),
    () => {
      f.controller.abort();

      throw new Error("Request canceled.");
    },
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    failure("aborted"),
  );

  f.verifyCalls(2);
});

test("ATA-032 ignores successful response received after cancellation", async () => {
  const f = fixture(
    json(accountA),
    () => {
      f.controller.abort();

      return json({ completed: [item] });
    },
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    failure("aborted"),
  );

  f.verifyCalls(2);
});

test("ATA-033 handles cancellation during response JSON parsing", async () => {
  const f = fixture(
    json(accountA),
    () => ({
      ok: true,
      status: 200,

      async json() {
        f.controller.abort();

        return { completed: [item] };
      },
    }),
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    failure("aborted"),
  );

  f.verifyCalls(2);
});

// ============================================================
// Fresh identity and retry behaviour — ATA-034 to ATA-036
// ============================================================

test("ATA-034 fresh identity detects account switching between operations", async () => {
  const f = fixture(
    json(accountA),
    json({ completed: [item] }),
    json(accountB),
  );

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    success([item]),
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, "lesson:claim"),
    failure("account-changed"),
  );

  f.verifyCalls(3);
});

test("ATA-035 fresh identity detects sign-out between operations", async () => {
  const f = fixture(
    json(accountA),
    json({ completed: [item] }),
    json(guest),
  );

  assert.deepEqual(
    await f.api.loadCompleted(accountA),
    success([item]),
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, "lesson:claim"),
    failure("unauthenticated"),
  );

  f.verifyCalls(3);
});

test("ATA-036 explicit retry succeeds after a temporary network failure", async () => {
  const f = fixture(
    json(accountA),
    () => {
      throw new Error("Temporary connection failure.");
    },
    json(accountA),
    json({ completed: [item] }),
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    failure("network"),
  );

  assert.deepEqual(
    await f.api.recordCompleted(accountA, item),
    success([item]),
  );

  f.verifyCalls(4);
});
