import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserTrainingCoordination } from "../dist-lib/client/training-coordination.js";

function barrier() {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
}

test("training writes serialize and release their lock after failure", async () => {
  const a = createBrowserTrainingCoordination(), b = createBrowserTrainingCoordination();
  const entered = barrier(), proceed = barrier();
  const trace = [];
  // LockManager holds an asynchronous callback until it settles.
  const first = a.write(async () => {
    trace.push("first"); entered.release(); await proceed.promise;
    throw new Error("write failure");
  });
  const rejected = assert.rejects(first, /write failure/);
  await entered.promise;
  const next = b.write(() => { trace.push("second"); return 42; });
  assert.deepEqual(trace, ["first"]);
  proceed.release();
  await rejected;
  assert.equal(await next, 42);
  assert.deepEqual(trace, ["first", "second"]);
});

test("completion gate permits concurrent verification but excludes recovery", async () => {
  const a = createBrowserTrainingCoordination(), b = createBrowserTrainingCoordination();
  const enteredA = barrier(), enteredB = barrier(), proceed = barrier();
  const first = a.completion(async () => { enteredA.release(); await proceed.promise; });
  const second = b.completion(async () => { enteredB.release(); await proceed.promise; });
  await Promise.all([enteredA.promise, enteredB.promise]);
  assert.equal(await b.recovery(async () => assert.fail("recovery must be blocked")), null);
  proceed.release();
  await Promise.all([first, second]);
  assert.equal(await a.recovery(async () => "recovered"), "recovered");
});

test("exclusive recovery excludes another recovery and releases on rejection", async () => {
  const a = createBrowserTrainingCoordination(), b = createBrowserTrainingCoordination();
  const entered = barrier(), proceed = barrier();
  const job = a.recovery(async () => {
    entered.release(); await proceed.promise; throw new Error("recovery failure");
  });
  const rejected = assert.rejects(job, /recovery failure/);
  await entered.promise;
  assert.equal(await b.recovery(async () => assert.fail("exclusive gate")), null);
  proceed.release();
  await rejected;
  assert.equal(await b.completion(async () => "done"), "done");
});

test("missing Web Locks fails closed without mutating data", async () => {
  const original = Object.getOwnPropertyDescriptor(navigator, "locks");
  Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
  try {
    const coordination = createBrowserTrainingCoordination();
    await assert.rejects(coordination.write(() => assert.fail("unsafe write")), /Web Locks/);
    await assert.rejects(coordination.completion(async () => assert.fail("unsafe completion")), /Web Locks/);
    await assert.rejects(coordination.recovery(async () => assert.fail("unsafe recovery")), /Web Locks/);
  } finally {
    if (original) Object.defineProperty(navigator, "locks", original);
    else delete navigator.locks;
  }
});
