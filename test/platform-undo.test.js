import test from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_PLATFORM_UNDO,
  parsePlatformUndoMessage,
  listenPlatformUndoMessages,
} from "../viewer/platform-undo.js";

for (const type of ["undo:available", "undo:state"]) {
  test(`${type} accepts timed, untimed, boolean-only and unavailable offers`, () => {
    assert.deepEqual(
      parsePlatformUndoMessage({ type, available: true, expiresAt: 12345 }),
      { available: true, expiresAt: 12345 },
    );
    assert.deepEqual(
      parsePlatformUndoMessage({ type, available: true, expiresAt: null }),
      { available: true, expiresAt: null },
    );
    assert.deepEqual(parsePlatformUndoMessage({ type, available: true }), {
      available: true,
      expiresAt: undefined,
    });
    assert.deepEqual(
      parsePlatformUndoMessage({ type, available: false, expiresAt: 12345 }),
      EMPTY_PLATFORM_UNDO,
    );
    assert.equal(parsePlatformUndoMessage({ type, available: "true" }), null);
    assert.equal(
      parsePlatformUndoMessage({ type, available: true, expiresAt: Infinity })
        .expiresAt,
      undefined,
    );
  });
}

test("undo listener accepts both parent message types and ignores foreign or malformed messages", () => {
  let listener;
  const received = [];
  const win = {
    parent: {},
    addEventListener(type, fn) {
      assert.equal(type, "message");
      listener = fn;
    },
    removeEventListener(type, fn) {
      assert.equal(type, "message");
      assert.equal(fn, listener);
      listener = undefined;
    },
  };
  const stop = listenPlatformUndoMessages(win, (...args) =>
    received.push(args),
  );
  for (const type of ["undo:available", "undo:state"]) {
    const data = { type, available: true, expiresAt: 12345 };
    listener({ source: {}, data });
    listener({ source: win.parent, data });
  }
  for (const data of [
    null,
    {},
    { type: "other", available: true },
    { type: "undo:state" },
  ]) {
    assert.equal(parsePlatformUndoMessage(data), null);
    listener({ source: win.parent, data });
  }
  assert.deepEqual(received, [
    [true, 12345],
    [true, 12345],
  ]);
  stop();
  assert.equal(listener, undefined);
});
