import test from "node:test";
import assert from "node:assert/strict";
import { countIn, visibleSongSeconds } from "../src/fall.ts";
// The suite only runs this file: the others come along.
import "./run.test.mjs";
import "./quiet.test.mjs";
import "./words.test.mjs";

test("silent count follows the first note in real seconds", () => {
  assert.deepEqual([-2, -1.5, -1, -0.5, 0, 1].map(t => countIn(0, t, 0.5)), ["", "3", "2", "1", "", ""]);
  assert.equal(countIn(1, 0.5, 0.25), "2");
  assert.equal(countIn(0, -1, 0.55), "");
});

for (const [speed, seconds] of [[0.25, 51.2], [0.5, 12.8], [1, 3.2], [1.5, 3.2], [2, 3.2]]) {
  test(`The 3.2 second slider at ${speed * 100}%`, () => {
    const ahead = visibleSongSeconds(3.2, speed);
    assert.ok(Math.abs(ahead / speed - seconds) < 1e-6);
  });
}
