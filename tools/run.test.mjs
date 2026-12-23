import test from "node:test";
import assert from "node:assert/strict";
import { choose, jump, NO_RUN, pressPlay, withRun } from "../src/run.ts";

const none = { plays: 1, seconds: 0, lastAt: 0, completions: 0, bestAccuracy: null, bestSpeed: null, mastered: false };
/** A song whose first note is at 1 s, as the player tells it. */
function player(tempo = 1) {
  let run = choose(NO_RUN, "both false", -2, 1), fresh = 0;
  const take = (r) => { run = r.run; fresh += r.fresh; };
  return {
    play: (at, t = tempo, loop = false) => take(pressPlay(run, at, 1, t, loop)),
    jump: (from, to, playing) => take(jump(run, from, to, 1, tempo, false, playing)),
    choose: (what, at) => { run = choose(run, what, at, 1); },
    end: (accuracy = 1) => withRun(none, run, accuracy, true),
    get fresh() { return fresh; },
  };
}

test("a run from the beginning counts, also with a pause", () => {
  const p = player();
  p.play(-2);
  p.play(30);
  assert.equal(p.fresh, 1, "a pause keeps the score");
  assert.deepEqual(p.end(), { ...none, completions: 1, bestAccuracy: 1, bestSpeed: 1, mastered: true });
});

test("only the last notes don't count", () => {
  const p = player();
  p.jump(-2, 60, false);
  p.play(60);
  assert.equal(p.end(), none);
  // Nor when the song is dragged there while it plays, before or after a pause.
  for (const playing of [true, false]) {
    const q = player();
    q.play(-2);
    q.jump(5, 60, playing);
    if (!playing) q.play(60);
    assert.equal(q.end(), none);
  }
});

test("a loop, other hands or Wait on the way don't count", () => {
  const looped = player();
  looped.play(-2, 1, true);
  assert.equal(looped.end(), none);
  const other = player();
  other.play(-2);
  other.choose("both true", 20);
  other.choose("both false", 21);
  assert.equal(other.end(), none);
  // Before the first note nothing is lost, and the same choice again isn't a change.
  const early = player();
  early.play(-2);
  early.choose("right false", 0.5);
  early.choose("right false", 30);
  assert.equal(early.end().completions, 1);
});

test("going back keeps the run, and going to the start begins a new one", () => {
  const p = player();
  p.play(-2);
  p.jump(30, 25, true);
  p.jump(30, 25, false);
  p.play(25);
  assert.equal(p.fresh, 1);
  assert.equal(p.end().completions, 1);
  p.jump(5, 60, true);
  p.jump(60, -2, true);
  assert.equal(p.fresh, 2);
  assert.equal(p.end().completions, 1);
});

test("the slowest tempo of the run counts", () => {
  const p = player(0.6);
  p.play(-2);
  p.play(30, 1.2);
  assert.equal(p.end().bestSpeed, 0.6);
  assert.equal(p.end().mastered, false);
  assert.equal(p.end(0.5).bestSpeed, null);
  assert.equal(p.end(null).bestAccuracy, null, "listening is finished too, but not judged");
});

test("what was stored before stays", () => {
  const before = { ...none, completions: 3, bestAccuracy: 0.97, bestSpeed: 1.5, mastered: true };
  const run = { ...NO_RUN, whole: true, tempo: 0.5 };
  assert.deepEqual(withRun(before, run, 0.4, false), { ...before, completions: 4 });
});
