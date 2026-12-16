import test from "node:test";
import assert from "node:assert/strict";
import { visibleSongSeconds } from "../src/fall.ts";

for (const [speed, seconds] of [[0.25, 51.2], [0.5, 12.8], [1, 3.2], [1.5, 3.2], [2, 3.2]]) {
  test(`The 3.2 second slider at ${speed * 100}%`, () => {
    const ahead = visibleSongSeconds(3.2, speed);
    assert.ok(Math.abs(ahead / speed - seconds) < 1e-6);
  });
}
