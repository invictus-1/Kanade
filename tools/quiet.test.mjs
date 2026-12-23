import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cameBack, oneWaiting, stayAwake, wantsFolders, whenChanged } from "../src/quiet.ts";
import { buildTree } from "../src/tree.ts";

const text = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");

test("a second in which nothing changes is drawn once", () => {
  const picture = { now: 3, notes: [], width: 100 };
  let drawn = 0;
  const look = whenChanged(() => Object.values(picture), () => drawn++);
  for (let i = 0; i < 60; i++) look();
  assert.equal(drawn, 1);
  for (const change of [{ now: 3.01 }, { width: 101 }, { notes: [] }]) {
    Object.assign(picture, change);
    look();
    look();
  }
  assert.equal(drawn, 4, "each change comes at once");
});

test("20 reports during one slow reading lead to one more reading", async () => {
  let running = null, reads = 0;
  const read = () => {
    reads++;
    const p = new Promise((r) => setTimeout(r, 20)).then(() => { if (running === p) running = null; });
    return (running = p);
  };
  read();
  const ask = oneWaiting(() => running, read);
  await Promise.all(Array.from({ length: 20 }, ask));
  assert.equal(reads, 2);
  await ask();
  assert.equal(reads, 3);
});

test("a folder that is there again is watched again", () => {
  const r = (path, missing) => ({ path, name: path, songs: 0, missing });
  assert.equal(cameBack([r("E", true)], [r("E", false)]), true);
  assert.equal(cameBack([r("E", false)], [r("E", false)]), false);
  assert.equal(cameBack([r("E", true)], [r("E", true)]), false);
  assert.equal(cameBack(undefined, [r("E", false)]), false);
});

test("folders are only looked for when someone chooses them", () => {
  assert.equal(wantsFolders(["C"], "home", "library"), false);
  assert.equal(wantsFolders(["C"], "settings", "sound"), false);
  assert.equal(wantsFolders(["C"], "settings", "library"), true);
  assert.equal(wantsFolders([], "home", "library"), true);
});

test("the phone's screen may go dark five minutes after the song", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let on = false;
  const stay = stayAwake((v) => (on = v));
  stay.playing(true);
  t.mock.timers.tick(3600e3);
  assert.equal(on, true, "as long as it plays");
  stay.playing(false);
  t.mock.timers.tick(299e3);
  assert.equal(on, true);
  t.mock.timers.tick(2e3);
  assert.equal(on, false);
  stay.playing(true);
  stay.stop();
  assert.equal(on, false, "nor outside the player");
});

test("10,000 folders side by side make a tree at once", () => {
  const songs = Array.from({ length: 10_000 }, (_, i) => ({ root: "R", folder: `Composer ${i}` }));
  songs.push({ root: "R", folder: "Composer 7/Op. 10" }, { root: "R", folder: "" });
  const started = performance.now();
  const [top] = buildTree({ roots: [{ path: "R", name: "R", songs: 0, missing: false }], songs });
  const took = performance.now() - started;
  assert.equal(top.children.length, 10_000);
  assert.equal(top.count, 10_002);
  assert.deepEqual([top.children[7].name, top.children[7].count, top.children[7].children[0].name], ["Composer 7", 2, "Op. 10"]);
  assert.ok(took < 100, `took ${took} ms`);
});

test("the texts say what happens", () => {
  const settings = text("src/screens/Settings.tsx");
  assert.ok(!/opens Kanade again|open again/.test(settings), "an update doesn't open Kanade by itself");
  assert.ok(!/(is|are) damaged/.test(settings), "a file with only drums isn't damaged");
});

test("the phone finds the newest release that has a phone file, and a long name ends soon", () => {
  const at = "src-tauri/gen/android/app/src/main/java/app/kanade/player/";
  const updater = text(at + "Updater.kt");
  const latest = updater.slice(updater.indexOf("private fun latest("), updater.indexOf("private fun stable("));
  assert.match(latest, /releases\?per_page=30/);
  assert.ok(!latest.includes("releases/latest"));
  assert.match(latest, /optBoolean\("draft"\) \|\| r\.optBoolean\("prerelease"\)\) continue/);
  assert.match(latest, /newer\(tag, it\.version\)/);
  assert.match(text(at + "Files.kt"), /var out = s\.take\(200\)\s+while/);
});
