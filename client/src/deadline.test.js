import test from "node:test";
import assert from "node:assert/strict";
import { withDeadline } from "./deadline.js";
test("returns completed work and forwards the signal", async () => {
  assert.equal(await withDeadline(signal => { assert.equal(signal.aborted, false); return 42; }, {timeoutMs:100}), 42);
});
test("deadline rejects even if operation ignores cancellation", async () => {
  let signal;
  await assert.rejects(withDeadline(s => {signal=s;return new Promise(()=>{});},{timeoutMs:10,message:"Timed out"}), /Timed out/);
  assert.equal(signal.aborted,true);
});
test("preserves original failures", async () => {
  await assert.rejects(withDeadline(()=>{throw new Error("offline");}), /offline/);
});
test("already cancelled operation never starts", async () => {
  const controller=new AbortController();controller.abort();
  let started=false;
  await assert.rejects(withDeadline(()=>{started=true;},{signal:controller.signal}), /cancelled/);
  assert.equal(started,false);
});
test("external cancellation aborts in-flight work", async () => {
  const controller=new AbortController();
  let observed;
  const pending=withDeadline(signal=>{observed=signal;return new Promise(()=>{});},{signal:controller.signal});
  await Promise.resolve();controller.abort();
  await assert.rejects(pending,/cancelled/);
  assert.equal(observed.aborted,true);
});
