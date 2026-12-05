# Kanade 奏

Play, practise and listen to MIDI files on a concert grand, on Windows.

- **Falling notes** coloured by hand onto an 88-key keyboard, with themes and key effects.
- **A real piano**: the Accurate-Salamander and Salamander grand pianos played through sfizz, with sustain pedal and 16 velocity layers.
- **Practice with a MIDI keyboard**: left hand, right hand or both; "wait for me" at each chord; play-along scoring; A–B loops.
- **A library** of your MIDI folders, kept up to date as files arrive, with a difficulty rating from measures pianists use (speed per hand, stretch, leaps, chords, hand independence, reading, stamina) and progress for every song.

## Install

Download **Kanade Setup** from the [latest release](https://github.com/invictus-1/kanade/releases/latest):

- `Kanade.Setup.<version>.exe`: small; downloads the pianos (about 1.5 GB) during the install.
- `Kanade.Setup.<version>.Offline.exe`: everything in one file.

It installs for your account only (no administrator prompt) and adds an uninstaller to Apps & features. Kanade checks for new versions once a day; **Settings → Updates** installs one in a click, keeping your pianos, songs and progress. Windows may warn that the installer is unrecognised because it isn't signed yet: choose **More info**, then **Run anyway**.

## Build

You need Rust, Node.js, Visual Studio 2022 (C++), CMake and the pianos in `instruments/` (see `NEXT-STEPS.md`).

```powershell
npm install
npx tauri dev                      # run the app
pwsh tools/make-installer.ps1      # build the installers into dist-installer/
```

## Credits

- Accurate-Salamander Grand Piano by the Accurate-Salamander Project (Chisato Yamauchi), from Salamander Grand Piano by Alexander Holm, CC BY 3.0.
- Salamander Grand Piano V3 by Alexander Holm, SFZ mapping by kinwie, CC BY 3.0.
- [sfizz](https://sfz.tools/sfizz/), BSD 2-Clause.
- Built with [Tauri](https://tauri.app/) and React.
