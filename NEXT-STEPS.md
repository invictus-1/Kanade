# Kanade — status (2026-12-04)

## Run it
- `npx tauri dev` from this folder: launches the app with hot reload. Rust changes rebuild it automatically.
- `npm run dev`: the interface alone in a browser, using a silent stand-in engine (for UI work).
- `target/release/kanade-render <sfz> <mid> <out.wav> [--speed x] [--live] [--paced]`: render a song through a piano.
- `target/release/kanade-inspect <folder>`: load every MIDI in a folder and report failures.
- `python tools/check_render.py renders/probe-*.wav`: pitch, dynamics, pedal and clipping checks.
- `python tools/make_test_midis.py`: regenerates `songs/` (probe and the Bach Prelude).
- `pwsh tools/make-installer.ps1`: builds the release app and setup, then writes to `dist-installer/`: the web installer (`Kanade Setup <version>.exe`, ~25 MB, downloads the pianos), the offline one (`… Offline.exe`, everything inside) and the piano packs (`pianos/*.pack`). `-PackOnly` skips the builds; `-Pianos` rebuilds the packs.
- Publishing: GitHub repo `invictus-1/kanade` (public). Piano packs live on the `pianos-1` release and are reused by every version; each app version gets its own release with both installers (`gh release create v<version> "dist-installer/Kanade Setup <version>.exe" "dist-installer/Kanade Setup <version> Offline.exe" --latest`). If the pianos change, bump `-PianoTag` so older installers keep working.
- `KANADE_TEST_PACK=<abs path>/dist-installer/pianos/salamander.pack.json cargo test --release -p kanade-setup --bin kanade-setup download`: downloads a published pack through a forced disconnect and checks it.
- `npm run dev:setup`: the setup screens alone in a browser (port 1431), with a simulated install. Add `?mode=uninstall`, `?update=1`, `?fail=1`, `?empty=1` or `?seconds=20` to see the other paths.

## What exists
- **Pianos** (`instruments/`, CC BY 3.0, credit shown in the app):
  - Accurate-Salamander v6.2e, `sfz_daw` flat set: the default.
  - Salamander Grand V3, FLAC.
- **sfizz 1.2.3** (`third_party/sfizz`, built with the VS 2022 generator into `build-vs/`, with `/d1trimfile:<repo folder>\` so the DLL holds no absolute source paths; the exact command is in `engine/build.rs`). The engine build copies `sfizz.dll` next to the binaries.
- **Engine** (`engine/`):
  - SFZ sampler wrapper and MIDI loader. The loader handles tempo maps and pedals, and assigns hands by track/channel part, falling back to a split at middle C.
  - Sample-accurate sequencer with lead-in, seek and speed.
  - WASAPI output through cpal, with a lock-free command queue and hot-swapping pianos.
  - Output peak limiter at −0.3 dBFS.
- **Difficulty** (`engine/src/difficulty.rs`): speed per hand, stretch, leaps, chords, hand independence, reading and stamina, each 0–1; a 0–10 score; levels 1–5 (Beginner … Virtuoso); the hardest 4-second passage. `DIFFICULTY=1 kanade-inspect <folder>` prints the breakdown for every file.
- **App** (`src-tauri/` + `src/`): four screens with animated transitions (`src/App.tsx` keeps the history; Esc goes back).
  - Home: menu (Play, Continue, Settings, Quit) over a silent self-playing prelude, recently played.
  - Library (`src/screens/Library.tsx`): folder tree, folder tiles, search (titles, original titles, folders), sort, level filter, favourites, recents, detail panel with a whole-song overview and the difficulty breakdown, "Hardest part" button. The scan (`src-tauri/src/library.rs`) runs on every core and caches to `%LOCALAPPDATA%/app.kanade.player/library-v1.json`.
  - Settings: MIDI folders (with suggestions found on the PC), pianos, volume, themes, key effects with a live preview, note speed, lead-in, shortcuts, credits.
  - Player: open or drop MIDI files; falling notes coloured by hand; 88-key keyboard that fits the song's range; hardest passage marked on the seek bar (Shift+H jumps there).
  - Key bloom effects; mouse and computer-key playing (A–K, Z/X octave).
  - Transport: seek, tempo 25–200%, volume, 5 themes, piano switcher.
  - Shortcuts: Space, Home, ←/→, [ ], Ctrl+O.
  - Practice (Player): Listen / Left / Right / Both hands with a MIDI keyboard; "wait for me" holds at each chord; play-along judges Perfect / Good / wrong / missed with a streak; A–B loop (Shift+0–3, Shift+W, Shift+L). MIDI keyboards connect automatically (`src-tauri/src/midi_input.rs`).
  - Progress per song: plays, time practised, completions, best accuracy and tempo, mastered; shown as a mark in the library and a panel in the detail view.
  - Library folders are watched (`src-tauri/src/watch.rs`); new or removed files appear without a rescan.
- **Installer** (`installer/` + `setup/`): a frameless, animated setup program built with Tauri.
  - Steps: Welcome (theme) → Music (MIDI folders found on the PC) → Options (folder, shortcuts, "Open with") → Install → Ready (the piano plays a chord, sparks). An existing install switches it to Update.
  - Per user, no admin: `%LOCALAPPDATA%/Programs/Kanade`, HKCU uninstall entry, Start menu and desktop shortcuts, App Paths, `OpenWithProgids` for .mid/.midi/.kar (never takes over the default app).
  - The files ride on the end of the exe (`installer/src/payload.rs`); `kanade-pack` writes them. The installed copy without the payload becomes `Uninstall Kanade.exe`, which removes only the files listed in `kanade-install.json`, optionally keeps settings, and runs its own farewell animation.
  - Setup hands its choices to the app through `%LOCALAPPDATA%/app.kanade.player/first-run.json`, read once by the `startup` command; the same command passes a MIDI file Kanade was opened with.
  - Testing without touching the system: `KANADE_SETUP_TEST=1` skips the registry and shortcuts; `KANADE_SETUP_SOURCE=<folder>` installs from a folder instead of a payload. These switches (and `KANADE_SETUP_REMOTE`, `KANADE_SETUP_AUTO`) work only in debug builds or with `cargo build --release -p kanade-setup --features test-switches`; the published setup ignores them.

## Kanade for Android (branch `android`, 2026-12-17; not pushed, not released)

The same engine and the same page as on Windows; `src/phone.ts` (`isPhone`, `bridge`) marks what differs.

**State:** built, tested in a virtual phone (Android 15) and on 2026-12-17 on a Galaxy S23 Ultra (Android 17), over USB. `release-android/Kanade-phone-test.apk` is on that phone (package `app.kanade.player.test`, with data of its own; take it off when the real Kanade comes).

**Measured on the phone:** opens in 0.2 to 0.4 s, 117 to 120 frames a second in the Prelude, sound in pieces of 96 frames (2 ms) with no drop-out, also with 24 notes a second and the pedal down (sound work 23 to 26 % of a core).

**Found there and fixed**
- The piano and the library sometimes never came at the first start: the page asked before the state was managed and was refused. Now the window is made at the end of the setup (`"create": false` in `tauri.android.conf.json`). Proven with a delay of 1.5 s at that place: old order 4 of 4 stuck, new order 0 of 4.
- Android ran the sound thread on its smallest cores: half of the blocks of a dense song were late, whatever the buffer. `engine/src/fast_cores.rs` asks for the others.
- The phone's quick way to the speaker (MMAP, shared by all apps) can jam while a paused stream is left there: every start is refused (`-898, stream was probably stolen`) until each app has closed its own. Kanade now closes its stream after 20 s of silence, and takes the ordinary way when the quick one refuses (`engine/src/quick_path.rs`); after resting it tries the quick one again.
- `scripts/android.mjs` packed the last core when the new one didn't compile, and called it good.

**Tried by hand on 2026-12-17:** everything works, no issues. Headphones, Bluetooth and a MIDI keyboard weren't named.

**A release needs**
1. The owner's yes, and the owner runs `pwsh -File scripts/make-android-key.ps1` in their own terminal (makes the key in `%USERPROFILE%\.kanade-release`; never open it, keep a copy of it: without it no update can ever be installed over the old app).
2. A new version number for Windows and Android together (the next would be 0.6.0), then `npm run android -- release` and VirusTotal for the APK.
3. The file on the release page is named `Kanade-<version>.apk` exactly; the phone's update looks for that name and for GitHub's SHA-256.

**How it is made**
- `npm run android` (`-- x86_64` for the emulator, `-- release`, `-- install`); everything is built in `%USERPROFILE%\.cache\kanade-android`, because Android's linker can't open a path with 生活 in it.
- `MainActivity.kt` (screen, Back, sound focus, the bridge `window.KanadePhone`), `Files.kt` (adding songs, the piano out of the APK), `Updater.kt` (as in Tenki; debug builds can be given a made-up release with `--es kanade-update-feed`).
- The piano: 8 velocity layers, 114 MB, from `tools/make_phone_piano.py`; 0.09 dB mean difference to the full one.
- `npm run dev` and `http://localhost:1430/?phone&insets=36,0,20,0` shows the phone's layout in a browser.

**Tested:** playing, tempo, practice, several fingers; files, folders, "open with", sharing, damaged and unreadable files, 1,500 songs; a call, Home, Back, turning, large letters; updates (good, damaged, another key, refused, left unanswered). A review by a second pair of eyes found 13 points, all but one fixed (an odd intent from a hostile app can end Kanade at its start on Android 10 to 12, in Tauri's own code; no data at risk).

## Verified
- Both pianos: pitch within ±5 cents through the middle, velocity response 29–35 dB, sustain pedal, no clipping.
- Real-time streaming render matches the exact render (residual −64 dB).
- CPU: densest test song runs at 5× real time or better.
- 478 / 478 MIDI files in `Documents/Synthesia` load, none fail; slowest load is 11 ms.
- Library scan of that folder: 0.33 s cold, 0.03 s from the cache (`KANADE_TEST_LIBRARY=<folder> cargo test --release --lib scan_and_cache`).
- Difficulty anchors: Bach's C major Prelude and River Flows in You come out Easy; Moonlight Sonata's 3rd movement and Erlkönig come out Virtuoso. The library spreads 40 / 82 / 144 / 112 / 100 across the five levels.

## Next ideas
- Silent count-in on a loop: it counts only before the song's first note, so a loop that starts later gets no count when it starts again (round 2 check, 2026-12-16).
- Difficulty: calibrate against published grades (Henle, ABRSM); tell left and right hands apart in single-track files with a fingering model.
- Piano realism settings: Accurate-Salamander's CC20–24 (sampled release, hammer, pedal noise, resonance).
- Output settings: device picker, buffer size, WASAPI exclusive mode, ASIO.
- General MIDI for non-piano tracks (FluidSynth + a GM SoundFont).
- Self-host the fonts (the design system's Google Fonts import needs internet).
- Sign the installer and app (an unsigned exe makes SmartScreen warn on first run).
- A single running instance, so opening a second MIDI file from Explorer goes to the open window.
