
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTrainingApi } from "../dist-lib/client/training-api.js";

/* Test utilities */

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

function guest() {
  return json({
    provider: "local",
    userId: null,
  });
}

function authenticated() {
  return json({
    provider: "local",
    userId: "test-user",
  });
}

function fixture(...responses) {
  const controller = new AbortController();
  const calls = [];

  async function mockFetch(path, options = {}) {
    calls.push({
      path,
      ...options,
    });

    const response = responses.shift();

    if (response === undefined) {
      throw new Error("Unexpected fetch request: " + path);
    }

    if (response instanceof Error) {
      throw response;
    }

    if (typeof response === "function") {
      return response(controller);
    }

    return response;
  }

  const api = createTrainingApi(
    controller.signal,
    mockFetch,
  );

  return {
    api,
    calls,
    controller,
  };
}

function paths(calls) {
  return calls.map((call) => call.path);
}

/* Guest authentication tests */

test("TA-001 guest GET is skipped", async () => {
  const { api, calls } = fixture(guest());

  assert.deepEqual(await api.loadCompleted(), []);
  assert.deepEqual(paths(calls), ["/auth/info"]);
});

test("TA-002 guest POST is skipped", async () => {
  const { api, calls } = fixture(guest());

  await api.recordCompleted(["lesson:intro"]);

  assert.deepEqual(paths(calls), ["/auth/info"]);
});

/* Authenticated synchronization tests */

test("TA-003 authenticated GET succeeds", async () => {
  const { api, calls } = fixture(
    authenticated(),
    json({ completed: ["lesson:intro"] }),
  );

  assert.deepEqual(await api.loadCompleted(), [
    "lesson:intro",
  ]);

  assert.deepEqual(paths(calls), [
    "/auth/info",
    "/api/training",
  ]);

  assert.equal(calls[1].method, "GET");
  assert.equal(calls[1].credentials, "same-origin");
  assert.equal(calls[1].cache, "no-store");
});

test("TA-004 authenticated POST succeeds", async () => {
  const { api, calls } = fixture(
    authenticated(),
    json({ completed: ["lesson:intro"] }),
  );

  await api.recordCompleted(["lesson:intro"]);

  assert.deepEqual(paths(calls), [
    "/auth/info",
    "/api/training",
  ]);

  assert.equal(calls[1].method, "POST");

  assert.deepEqual(JSON.parse(calls[1].body), {
    id: "lesson:intro",
  });

  assert.equal(
    calls[1].headers["Content-Type"],
    "application/json",
  );

  assert.equal(calls[1].credentials, "same-origin");
});

/* Identity failure tests */

test("TA-005 offline identity request", async () => {
  const { api, calls } = fixture(
    new TypeError("Failed to fetch"),
  );

  assert.deepEqual(await api.loadCompleted(), []);
  assert.deepEqual(paths(calls), ["/auth/info"]);
});

test("TA-006 identity endpoint returns an error", async () => {
  const { api, calls } = fixture(
    json({ error: "Unavailable" }, 503),
  );

  assert.deepEqual(await api.loadCompleted(), []);
  assert.deepEqual(paths(calls), ["/auth/info"]);
});

test("TA-007 invalid identity data", async () => {
  const { api, calls } = fixture(
    json({ provider: "local", userId: 123 }),
  );

  assert.deepEqual(await api.loadCompleted(), []);
  assert.deepEqual(paths(calls), ["/auth/info"]);
});

test("TA-008 empty user identifier", async () => {
  const { api, calls } = fixture(
    json({ provider: "local", userId: "   " }),
  );

  await api.recordCompleted(["lesson:intro"]);

  assert.deepEqual(paths(calls), ["/auth/info"]);
});

test("TA-009 invalid identity JSON", async () => {
  const { api, calls } = fixture(
    new Response("Not valid JSON", { status: 200 }),
  );

  assert.deepEqual(await api.loadCompleted(), []);
  assert.deepEqual(paths(calls), ["/auth/info"]);
});

/* Navigation cancellation tests */

test("TA-010 already aborted GET", async () => {
  const { api, calls, controller } = fixture();

  controller.abort();

  assert.deepEqual(await api.loadCompleted(), []);
  assert.equal(calls.length, 0);
});

test("TA-011 already aborted POST", async () => {
  const { api, calls, controller } = fixture();

  controller.abort();

  await api.recordCompleted(["lesson:intro"]);

  assert.equal(calls.length, 0);
});

test("TA-012 cancellation during identity check", async () => {
  const { api, calls } = fixture((controller) => {
    controller.abort();
    return authenticated();
  });

  assert.deepEqual(await api.loadCompleted(), []);
  assert.deepEqual(paths(calls), ["/auth/info"]);
});

/* Session expiry tests */

test("TA-013 expired session during GET", async () => {
  const { api, calls } = fixture(
    authenticated(),
    json({ error: "Sign in required" }, 401),
  );

  assert.deepEqual(await api.loadCompleted(), []);

  assert.deepEqual(paths(calls), [
    "/auth/info",
    "/api/training",
  ]);
});

test("TA-014 expired session during POST", async () => {
  const { api, calls } = fixture(
    authenticated(),
    json({ error: "Sign in required" }, 401),
  );

  await api.recordCompleted(["lesson:intro"]);

  assert.deepEqual(paths(calls), [
    "/auth/info",
    "/api/training",
  ]);
});

/* Completion response validation */

test("TA-015 invalid completion response", async () => {
  const { api, calls } = fixture(
    authenticated(),
    json({ completed: "invalid" }),
  );

  assert.deepEqual(await api.loadCompleted(), []);
  assert.equal(calls.length, 2);
});

test("TA-016 filter invalid completion identifiers", async () => {
  const { api } = fixture(
    authenticated(),
    json({
      completed: [
        "lesson:intro",
        42,
        null,
        "puzzle:example",
        {},
        false,
      ],
    }),
  );

  assert.deepEqual(await api.loadCompleted(), [
    "lesson:intro",
    "puzzle:example",
  ]);
});

test("TA-017 empty completion array", async () => {
  const { api, calls } = fixture();

  await api.recordCompleted([]);

  assert.equal(calls.length, 0);
});

/* Multiple completion identifiers */

test("TA-018 daily puzzle synchronization", async () => {
  const ids = [
    "puzzle:example",
    "daily:2026-11-29",
  ];

  const { api, calls } = fixture(
    authenticated(),
    json({ completed: [ids[0]] }),
    json({ completed: ids }),
  );

  await api.recordCompleted(ids);

  assert.deepEqual(paths(calls), [
    "/auth/info",
    "/api/training",
    "/api/training",
  ]);

  assert.deepEqual(
    calls.slice(1).map((call) => JSON.parse(call.body)),
    ids.map((id) => ({ id })),
  );

  assert.deepEqual(ids, [
    "puzzle:example",
    "daily:2026-11-29",
  ]);
});

test("TA-019 stop synchronization after failed POST", async () => {
  const { api, calls } = fixture(
    authenticated(),
    json({ error: "Unavailable" }, 500),
  );

  await api.recordCompleted([
    "puzzle:example",
    "daily:2026-11-29",
  ]);

  assert.deepEqual(paths(calls), [
    "/auth/info",
    "/api/training",
  ]);
});

test("TA-020 cancellation between POST requests", async () => {
  const { api, calls } = fixture(
    authenticated(),
    (controller) => {
      controller.abort();
      return json({ completed: ["puzzle:example"] });
    },
  );

  await api.recordCompleted([
    "puzzle:example",
    "daily:2026-11-29",
  ]);

  assert.deepEqual(paths(calls), [
    "/auth/info",
    "/api/training",
  ]);
});

/* Training endpoint network failures */

test("TA-021 training GET network failure", async () => {
  const { api, calls } = fixture(
    authenticated(),
    new TypeError("Failed to fetch"),
  );

  assert.deepEqual(await api.loadCompleted(), []);

  assert.deepEqual(paths(calls), [
    "/auth/info",
    "/api/training",
  ]);
});

test("TA-022 training POST network failure", async () => {
  const { api, calls } = fixture(
    authenticated(),
    new TypeError("Failed to fetch"),
  );

  await api.recordCompleted(["lesson:intro"]);

  assert.deepEqual(paths(calls), [
    "/auth/info",
    "/api/training",
  ]);
});

/* Compatibility and fresh identity checks */

test("TA-023 hosted Sites identity", async () => {
  const { api, calls } = fixture(
    json({
      provider: "sites",
      userId: "sites-test-user",
    }),
    json({ completed: ["lesson:intro"] }),
  );

  assert.deepEqual(await api.loadCompleted(), [
    "lesson:intro",
  ]);

  assert.deepEqual(paths(calls), [
    "/auth/info",
    "/api/training",
  ]);
});

test("TA-024 fresh authentication check after sign-out", async () => {
  const { api, calls } = fixture(
    authenticated(),
    json({ completed: ["lesson:intro"] }),
    guest(),
  );

  assert.deepEqual(await api.loadCompleted(), [
    "lesson:intro",
  ]);

  await api.recordCompleted(["lesson:second"]);

  assert.deepEqual(paths(calls), [
    "/auth/info",
    "/api/training",
    "/auth/info",
  ]);
});
