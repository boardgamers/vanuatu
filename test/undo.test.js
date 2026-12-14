import test from "node:test";
import assert from "node:assert/strict";
import * as E from "../engine/index.js";

// Keep every position on a seeded, legal history. Hand-editing an action-phase
// fixture makes replay reject the position even when the displayed move is legal.
function trace(
  count,
  {
    seed = "undo-trace",
    settings = false,
    risingWaters = false,
    limit = 100,
  } = {},
) {
  let state = E.init(
    count,
    risingWaters ? ["rising-waters"] : [],
    { characters: false },
    seed,
  );
  if (settings)
    for (let p = 0; p < count; p++)
      state = E.setPlayerSettings(state, p, { autoRetrieve: true });
  const steps = [];
  for (let i = 0; i < limit && !state.finished; i++) {
    const before = state;
    const player = state.actor;
    state = E.moveAI(state, player);
    steps.push({
      before,
      after: state,
      player,
      move: state._history.at(-1).move,
    });
  }
  return steps;
}

const handoff = ({ before, after, player }) =>
  before.actor === player && after.actor !== player;
const action = (step) =>
  step.move.type === "act" ? step.move.action : step.move.type;
const secretDraws = (s) => [
  s._tileDeck,
  s._touristDeck,
  s._demandDeck,
  s._demandDiscards,
  s._rng,
  s._restAvailable,
];

// A fresh replay of the exact prior boundary is part of the undo contract,
// including hidden state and the full history/frames, not merely public board.
function assertSafe(step, entries = 1) {
  const { before, after, player } = step;
  assert.ok(handoff(step), "the move must actually pass the turn");
  assert.equal(E.logLength(after), E.logLength(before) + entries);
  assert.deepEqual(secretDraws(after), secretDraws(before));
  assert.equal(E.canUndoMove(before, after, player), true);
  assert.deepEqual(E.replay(after, { to: E.logLength(before) }), before);
}

function assertBlocked(step) {
  assert.equal(E.canUndoMove(step.before, step.after, step.player), false);
}

const two = trace(2);
const three = trace(3);
const waters = trace(3, { risingWaters: true, limit: 45 });

// Pick independently produced turns rather than substituting synthetic moves
// into a saved state: each example must be recognized by availableMoves.
test("undo permits real plan and all nine action handoffs with untouched secrets", () => {
  for (const kind of [
    "plan",
    "sail",
    "fish",
    "explore",
    "sell",
    "build",
    "buy",
    "draw",
    "tourist",
  ]) {
    const step = [...two, ...three].find(
      (candidate) =>
        action(candidate) === kind &&
        handoff(candidate) &&
        E.logLength(candidate.after) === E.logLength(candidate.before) + 1 &&
        JSON.stringify(secretDraws(candidate.before)) ===
          JSON.stringify(secretDraws(candidate.after)) &&
        candidate.before.phase !== "rest" &&
        candidate.after.phase !== "rest",
    );
    assert.ok(step, `missing legal ${kind} handoff`);
    assertSafe(step);
  }
});

test("a free treasure exchange alone is not undoable, but it can precede a safe handoff", () => {
  const explore = two.find(
    (step) =>
      action(step) === "explore" &&
      step.after.players[step.player].treasures.length,
  );
  assert.ok(explore);
  // Continue the same legal history until the treasure owner's next turn.
  const turn = two.find(
    (step) =>
      step.before._history.length > explore.after._history.length &&
      step.player === explore.player &&
      step.before.players[step.player].treasures.length &&
      step.before.phase === "actions" &&
      handoff(step) &&
      JSON.stringify(secretDraws(step.before)) ===
        JSON.stringify(secretDraws(step.after)),
  );
  assert.ok(turn, "treasure owner needs a subsequent action handoff");
  const values = [turn.before.players[turn.player].treasures[0]];
  const free = E.move(turn.before, { type: "treasure", values }, turn.player);
  assert.equal(free.actor, turn.player);
  assert.equal(E.canUndoMove(turn.before, free, turn.player), false);
  const next = E.availableMoves(free, turn.player).find(
    (m) => !["treasure", "beg"].includes(m.type),
  );
  assert.ok(next);
  const after = E.move(free, next, turn.player);
  assertSafe({ before: turn.before, after, player: turn.player }, 2);
  assert.equal(after._history.length, turn.before._history.length + 2);
  assert.deepEqual(
    after._history.slice(-2).map((h) => h.p),
    [turn.player, turn.player],
  );
});

test("deck draws and round transitions are not undoable, even with a handoff", () => {
  const ending = [...two, ...three].find(
    (step) =>
      handoff(step) &&
      step.after.round > step.before.round &&
      step.after._touristDeck.length < step.before._touristDeck.length,
  );
  assert.ok(ending, "expected real end-of-round tourist draw");
  assertBlocked(ending);
  assert.ok(
    ending.after.events
      .slice(ending.before.events.length)
      .some((e) => e.type === "round"),
  );
  const twoPlayerDraw = two.find(
    (step) =>
      step.after.round > step.before.round &&
      step.after._rng > step.before._rng &&
      JSON.stringify(step.after.characters) !==
        JSON.stringify(step.before.characters),
  );
  assert.ok(twoPlayerDraw, "expected a new two-player character offer");
  assertBlocked(twoPlayerDraw);
  const replenish = two.find(
    (step) => step.after._tileDeck.length < step.before._tileDeck.length,
  );
  assert.ok(replenish, "expected placement to replenish upcoming tiles");
  assertBlocked(replenish);
});

test("a real end-of-round export demand reveal blocks undo", () => {
  const reveal = three.find(
    (step) =>
      handoff(step) &&
      step.after.round === step.before.round + 1 &&
      step.before.demands.some((d) => d.filled.every(Boolean)) &&
      step.after._demandDeck.length < step.before._demandDeck.length,
  );
  assert.ok(reveal, "expected a fulfilled export demand to be replaced");
  assert.ok(
    reveal.after.demands.some(
      (d) => !reveal.before.demands.some((old) => old.id === d.id),
    ),
    "the newly exposed demand must be visible",
  );
  assertBlocked(reveal);
});

test("an actual completed game's final handoff cannot be undone", () => {
  // Reuse the end of the three-player trace instead of simulating a second game.
  let state = three.at(-1).after;
  let final;
  for (let i = 0; i < 100 && !state.finished; i++) {
    const before = state;
    const player = state.actor;
    state = E.moveAI(state, player);
    if (state.finished) final = { before, after: state, player };
  }
  assert.ok(final, "seeded legal play must reach final scoring");
  assert.equal(final.before.round, 8);
  assert.equal(final.after.phase, "ended");
  assert.equal(final.after.actor, undefined);
  assert.ok(
    final.after.events
      .slice(final.before.events.length)
      .some((e) => e.type === "end"),
  );
  assertBlocked(final);
});

test("public character choice is safe; private rest choice/disclosure cannot undo", () => {
  const character = two.find(
    (step) => step.move.type === "character" && handoff(step),
  );
  assert.ok(character);
  assertSafe(character);
  const rest = [...two, ...three].find(
    (step) =>
      step.move.type === "rest" &&
      handoff(step) &&
      step.after.round === step.before.round,
  );
  assert.ok(rest, "expected rest choice before the round ends");
  assertBlocked(rest);
  const disclosure = two.find((step) =>
    step.after.events
      .slice(step.before.events.length)
      .some((e) => e.type === "restBonus"),
  );
  assert.ok(disclosure);
  assertBlocked(disclosure);
});

test("Rising Waters round-boundary RNG rolls are not undoable", () => {
  const rolled = waters.find(
    (step) => step.after._rng > step.before._rng && step.after.round === 2,
  );
  assert.ok(rolled, "round two should roll a water countdown");
  assertBlocked(rolled);
});

test("a deterministic Rising Waters countdown decrement remains undoable", () => {
  const decrement = waters.find(
    (step) =>
      step.move.type === "act" &&
      handoff(step) &&
      step.before.round === step.after.round &&
      step.before.waterCountdown > 1 &&
      step.after.waterCountdown === step.before.waterCountdown - 1 &&
      !step.after.waterTriggered &&
      step.before._rng === step.after._rng &&
      step.before.phase === "actions" &&
      step.after.phase === "actions" &&
      JSON.stringify(secretDraws(step.before)) ===
        JSON.stringify(secretDraws(step.after)),
  );
  assert.ok(
    decrement,
    "expected an action to tick down without flooding or rolling",
  );
  assertSafe(decrement);
});

test("player settings replay exactly when a handoff has no automatic retrieval", () => {
  const step = trace(3, { settings: true, limit: 15 }).find(
    (candidate) => candidate.move.type === "plan" && handoff(candidate),
  );
  assert.ok(step);
  assertSafe(step);
});

test("replay restores exact names and settings after earlier metadata changes", () => {
  let state = E.init(3, [], { characters: false }, "undo-metadata-history");
  let safe;
  for (let i = 0; i < 20; i++) {
    if (i === 0) E.setPlayerMetaData(state, 0, { name: "Malia" });
    if (i === 2) state = E.setPlayerSettings(state, 1, { autoRetrieve: false });
    if (i === 5) E.setPlayerMetaData(state, 1, { name: "Iona" });
    if (i === 7) state = E.setPlayerSettings(state, 1, { autoRetrieve: true });
    const before = state;
    const player = state.actor;
    state = E.moveAI(state, player);
    if (
      i > 8 &&
      handoff({ before, after: state, player }) &&
      before.round === state.round &&
      before.phase !== "rest" &&
      state.phase !== "rest" &&
      JSON.stringify(secretDraws(before)) === JSON.stringify(secretDraws(state))
    ) {
      safe = { before, after: state, player };
      break;
    }
  }
  assert.ok(safe, "expected a later legal handoff after metadata changes");
  assert.equal(safe.before.players[0].name, "Malia");
  assert.equal(safe.before.players[1].name, "Iona");
  assert.equal(safe.before.players[1].settings.autoRetrieve, true);
  assert.ok(
    safe.before._history.some((h) => h.autoRetrieve?.[1] === false),
    "an older history entry must have used the prior retrieval setting",
  );
  assertSafe(safe);
});

test("automatic retrieval of another player's markers blocks undo", () => {
  const step = trace(3, { settings: true, limit: 65 }).find(
    (step) =>
      handoff(step) &&
      step.after.round === step.before.round &&
      step.after.events
        .slice(step.before.events.length)
        .some((event) => event.type === "discard" && event.p !== step.player),
  );
  assert.ok(step, "expected an automatic opponent retrieval during a handoff");
  assert.equal(step.after._history.length, step.before._history.length + 1);
  assertBlocked(step);
});

test("dropped-player AI and out-of-turn free actions do not qualify", () => {
  let before = E.init(3, [], { characters: false }, "undo-trace");
  before = E.dropPlayer(before, (before.actor + 1) % 3);
  const player = before.actor;
  const after = E.moveAI(before, player);
  assert.ok(after._history.length > before._history.length + 1);
  assertBlocked({ before, after, player });

  const owner = three.find((step) =>
    step.before.players.some(
      (p, q) =>
        q !== step.player &&
        p.treasures.length &&
        step.before.phase === "actions",
    ),
  );
  assert.ok(owner);
  const other = owner.before.players.findIndex(
    (p, q) => q !== owner.player && p.treasures.length,
  );
  const free = E.move(
    owner.before,
    {
      type: "treasure",
      values: [owner.before.players[other].treasures[0]],
    },
    other,
  );
  assert.equal(free.actor, owner.before.actor);
  assert.equal(E.canUndoMove(owner.before, free, other), false);
});

test("dropped seats cannot request undo and seat-status changes invalidate an offer", () => {
  const before = E.init(3, [], { characters: false }, "undo-dropped-seat");
  const player = before.actor;
  before.players[player].dropped = true;
  // Reproduce a dropped seat's standalone AI move, without an intervening
  // opponent action that would otherwise independently disqualify the handoff.
  const after = E.moveAI(before, player);
  assert.notEqual(after.actor, player);
  assert.equal(after._history.length, before._history.length + 1);
  assert.deepEqual(E.replay(after, { to: E.logLength(before) }), before);
  assertBlocked({ before, after, player });

  const human = E.init(3, [], { characters: false }, "undo-dropped-seat");
  const humanAfter = E.moveAI(human, player);
  assertSafe({ before: human, after: humanAfter, player });
  for (const seat of [player, (player + 1) % human.players.length]) {
    const droppedBefore = structuredClone(human);
    droppedBefore.players[seat].dropped = true;
    assertBlocked({ before: droppedBefore, after: humanAfter, player });
    const droppedAfter = structuredClone(humanAfter);
    droppedAfter.players[seat].dropped = true;
    assertBlocked({ before: human, after: droppedAfter, player });
  }
});

test("a legal out-of-turn Beggar exchange cannot qualify for undo", () => {
  const offer = two.find(
    (step) =>
      step.before.phase === "character" &&
      step.before.characters.includes("beggar") &&
      step.before.players[step.player].score > 0,
  );
  assert.ok(offer, "expected a scored player to be offered Beggar");
  const player = offer.player;
  const before = E.move(
    offer.before,
    { type: "character", character: "beggar" },
    player,
  );
  assert.notEqual(before.actor, player);
  const beg = E.availableMoves(before, player).find((m) => m.type === "beg");
  assert.ok(beg, "Beggar must be a legal out-of-turn free move");
  assert.equal(E.canMoveOutOfTurn(before, beg, player), true);
  const after = E.move(before, beg, player);
  assert.equal(after.actor, before.actor);
  assert.equal(
    after.players[player].score,
    before.players[player].score - beg.amount,
  );
  assert.equal(
    after.players[player].money,
    before.players[player].money + beg.amount,
  );
  assertBlocked({ before, after, player });
});

test("invalid, stripped, ended and fabricated histories fail closed without throwing", () => {
  const step = three.find(
    (candidate) => action(candidate) === "sail" && handoff(candidate),
  );
  assert.ok(step);
  const { before, after, player } = step;
  const pristineBefore = structuredClone(before);
  const pristineAfter = structuredClone(after);
  const bad = (b, a, p = player) =>
    assert.doesNotThrow(() => assert.equal(E.canUndoMove(b, a, p), false));
  bad(null, after);
  bad(before, null);
  bad(E.stripSecret(before, player), after);
  bad(before, E.stripSecret(after, player));
  bad(before, after, (player + 1) % before.players.length);
  bad(before, after, -1);
  bad(before, after, before.players.length);
  bad(before, after, 0.5);
  bad(before, after, NaN);
  bad(before, { ...after, players: after.players.slice(0, -1) });
  bad({ ...before, players: before.players.slice(0, -1) }, after);
  bad(before, before);
  bad({ ...before, finished: true }, after);
  bad(before, { ...after, finished: true });
  bad({ ...before, actor: (player + 1) % before.players.length }, after);
  bad(before, { ...after, actor: player });
  bad(before, { ...after, _history: [] });
  bad(before, { ...after, _frames: [] });
  bad(before, { ...after, _history: null });
  bad(before, { ...after, _setup: null });
  bad(before, {
    ...after,
    _frames: [
      ...after._frames.slice(0, -1),
      { ...after._frames.at(-1), actor: player },
    ],
  });
  bad(before, {
    ...after,
    _history: [
      ...after._history.slice(0, -1),
      { p: (player + 1) % before.players.length, move: step.move },
    ],
  });
  bad(before, {
    ...after,
    _history: [
      ...after._history.slice(0, -1),
      { p: player, move: { type: "bogus" } },
    ],
  });
  bad(before, { ...after, _seed: "forged-seed" });
  bad(before, { ...after, _rng: after._rng + 1 });
  bad(before, { ...after, _touristDeck: [...after._touristDeck].reverse() });
  bad(before, { ...after, _tileDeck: [...after._tileDeck].reverse() });
  bad(before, { ...after, _demandDeck: [...after._demandDeck].reverse() });
  bad(before, {
    ...after,
    _restAvailable: [...after._restAvailable].reverse(),
  });
  assert.deepEqual(before, pristineBefore);
  assert.deepEqual(after, pristineAfter);
});
