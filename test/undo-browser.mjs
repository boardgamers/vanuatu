// BGS "Undo my move": untimed solo undo and timed multiplayer handoff undo.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve, extname } from "node:path";
import {
  EMPTY_PLATFORM_UNDO,
  mergePlatformUndo,
  isPlatformUndoActive,
  remainingUndoSeconds,
  nextCountdownTickMs,
  listenPlatformUndoMessages,
} from "../viewer/platform-undo.js";

const deadline = Date.now() + 50_000;
const messageFirst = mergePlatformUndo(EMPTY_PLATFORM_UNDO, true, deadline);
assert.deepEqual(mergePlatformUndo(messageFirst, true), messageFirst);
assert.deepEqual(
  mergePlatformUndo(
    mergePlatformUndo(EMPTY_PLATFORM_UNDO, true),
    true,
    deadline,
  ),
  messageFirst,
);
assert.deepEqual(mergePlatformUndo(messageFirst, false), EMPTY_PLATFORM_UNDO);
assert.equal(remainingUndoSeconds(messageFirst, deadline - 47_200), 48);
assert.equal(nextCountdownTickMs(deadline, deadline - 47_200), 220);
assert.equal(isPlatformUndoActive(messageFirst, deadline), false);
assert.equal(remainingUndoSeconds({ available: true, expiresAt: null }), null);
let listener;
const parent = {};
const received = [];
const fakeWindow = {
  parent,
  addEventListener(_type, fn) {
    listener = fn;
  },
  removeEventListener(_type, fn) {
    if (fn === listener) listener = null;
  },
};
const stop = listenPlatformUndoMessages(fakeWindow, (...args) =>
  received.push(args),
);
listener({
  source: {},
  data: { type: "undo:available", available: true, expiresAt: deadline },
});
listener({
  source: parent,
  data: { type: "undo:available", available: true, expiresAt: deadline },
});
listener({
  source: {},
  data: { type: "undo:state", available: true, expiresAt: deadline },
});
listener({
  source: parent,
  data: { type: "undo:state", available: true, expiresAt: deadline },
});
listener({
  source: parent,
  data: { type: "undo:state", available: false },
});
listener({
  source: parent,
  data: { type: "undo:available", available: false },
});
assert.deepEqual(received, [
  [true, deadline],
  [true, deadline],
  [false, null],
  [false, null],
]);
stop();
assert.equal(listener, null);

const dist = resolve("dist");
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const path = resolve(
      dist,
      "." + (url.pathname === "/" ? "/index.html" : url.pathname),
    );
    if (!path.startsWith(dist + "/")) throw Error("Invalid path");
    res.setHeader(
      "Content-Type",
      { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[
        extname(path)
      ] ?? "application/octet-stream",
    );
    res.end(await readFile(path));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
server.unref();
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : {}),
});
const errors = [];
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.on("pageerror", (e) => errors.push(e.message));
await page.addInitScript(() => localStorage.setItem("vanuatu-map-view", "2d"));
await page.goto(`http://127.0.0.1:${server.address().port}/?new&hotseat`);
await page.waitForSelector("[data-character-choice]");

const undo = page.locator("[data-undo-move]");
assert.equal(await undo.count(), 0, "hidden until BGS offers undo");
await page.evaluate(() => window.vanuatuDemo.ui.setUndoAvailable(true));
assert.equal(await undo.getAttribute("title"), "Undo my move");
await undo.click();
assert.equal(await page.evaluate(() => window.vanuatuDemo.undoRequests), 1);

await page.evaluate(() => window.vanuatuDemo.ui.setEnabled(false));
assert.equal(await undo.count(), 0, "hidden while replaying");
await page.evaluate(() => window.vanuatuDemo.ui.setEnabled(true));
await page.evaluate(() => window.vanuatuDemo.ui.setUndoAvailable(false));
assert.equal(await undo.count(), 0);

// A solo bot game still exposes untimed undo, without a countdown.
await page.evaluate(() => window.vanuatuDemo.ui.setUndoAvailable(true, null));
assert.equal(await undo.count(), 1);
assert.equal(await page.locator("[data-undo-countdown]").count(), 0);
await page.evaluate(() => window.vanuatuDemo.ui.setUndoAvailable(false));

// Deadline first and callback first must both preserve the deadline.
await page.evaluate(() => {
  const ui = window.vanuatuDemo.ui;
  ui.setUndoAvailable(true, Date.now() + 4300);
  ui.setUndoAvailable(true);
});
assert.equal(await undo.getAttribute("title"), "Undo my move");
assert.match(
  await page.locator("[data-undo-countdown]").innerText(),
  /^[1-5]s$/,
);
await page.screenshot({ path: "/tmp/moon-5a9a826c-vanuatu-undo.png" });
const first = Number(
  (await page.locator("[data-undo-countdown]").innerText()).replace("s", ""),
);
await page.waitForFunction((initial) => {
  const badge = document.querySelector("[data-undo-countdown]");
  return badge && parseInt(badge.textContent, 10) < initial;
}, first);
await page.waitForFunction(
  () => !document.querySelector("[data-undo-move]"),
  null,
  { timeout: 6000 },
);
assert.equal(
  await undo.count(),
  0,
  "expired undo disappears without a BGS callback",
);
await page.evaluate(() => window.vanuatuDemo.ui.setUndoAvailable(false));
await page.evaluate(() => {
  const ui = window.vanuatuDemo.ui;
  ui.setUndoAvailable(true);
  ui.setUndoAvailable(true, Date.now() + 8000);
});
assert.equal(await page.locator("[data-undo-countdown]").count(), 1);
await page.evaluate(() => {
  const button = document.querySelector("[data-undo-move]");
  button.click();
  button.click();
});
assert.equal(
  await page.evaluate(() => window.vanuatuDemo.undoRequests),
  2,
  "rapid double click sends only one more undo",
);
assert.equal(await undo.count(), 0, "pending undo is hidden");
await page.evaluate(() => window.vanuatuDemo.ui.setUndoAvailable(true));
assert.equal(await undo.count(), 0, "repeated true does not clear pending");
await page.evaluate(() => window.vanuatuDemo.ui.setUndoAvailable(false));
assert.equal(await undo.count(), 0);
assert.deepEqual(errors, []);
await browser.close();
console.log("undo control ok");
