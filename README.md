![Kanade, learn piano with falling notes](docs/banner.svg)

<h1 align="center">奏 Kanade</h1>

<p align="center">
  <b>A free Synthesia alternative for Windows.</b><br>
  Learn piano with falling notes, play along on your MIDI keyboard, and hear every song on a real concert grand.
</p>

[Install Kanade](#install-in-a-minute) · [Build from source](#build-from-source)

<p align="center">
  <a href="https://github.com/invictus-1/kanade/releases/latest"><img alt="Download for Windows" src="https://img.shields.io/github/v/release/invictus-1/kanade?label=Download%20for%20Windows&style=for-the-badge&color=d8b45c&labelColor=1a1408"></a>
  <a href="https://github.com/invictus-1/kanade/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/invictus-1/kanade/total?style=for-the-badge&color=7189ab&labelColor=1a1408"></a>
  <img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-7189ab?style=for-the-badge&labelColor=1a1408">
</p>

<p align="center">
  <b>Want the whole suite?</b> <a href="https://github.com/invictus-1/Seikatsu/releases/latest">Get Seikatsu</a>: one installer for every app, and it keeps them up to date.
</p>

<p align="center">
  <img src="docs/screenshots/player.png" alt="Kanade playing a MIDI file: coloured notes fall onto an 88-key piano, each labelled with its note name" width="100%">
</p>

Kanade (奏, "to play music" in Japanese) turns any MIDI file into a piano lesson. Notes fall onto an 88-key keyboard, coloured by hand and labelled with their names. Play along on a MIDI keyboard and Kanade waits for you, scores you and tells you where to practise next. Or just sit back and listen: every note is played on a sampled concert grand, not a General MIDI beep.

**No account. No subscription. Nothing locked behind a paywall.** Every feature is in the free download.

## Why Kanade

- 🎹 **A real grand piano.** Two sampled Salamander grands (about 1.5 GB of samples at 48 kHz / 24-bit), played through the sfizz engine with the sustain pedal and 16 velocity layers.
- 🎼 **Learn any song you can find as MIDI.** `.mid`, `.midi` and `.kar` files, from your own folders or a double-click in Explorer.
- 🖐️ **Practise one hand at a time.** Left, right or both, with "wait for me" at every chord, loops, slow practice and play-along scoring.
- 📊 **Knows how hard a song is before you start.** Every song is rated from Beginner to Virtuoso on seven things pianists actually struggle with.
- ⌨️ **No MIDI keyboard? No problem.** Practise on your computer keyboard, or just watch and listen.
- 🎨 **Looks the part.** Five themes, glowing key effects and adjustable note names, in a window that remembers how you left it.
- 🌏 **English, Deutsch, Español, Русский, 中文, 日本語 and 한국어.** In the language of Windows, or the one you choose in Settings.

## Practise with your MIDI keyboard

<p align="center"><img src="docs/screenshots/practice.png" alt="Practice mode: the right hand is played by the student, with a live accuracy of 100%, a streak of 14 and a score" width="100%"></p>

Plug in a USB MIDI keyboard (it connects by itself, even mid-song) or use your computer keyboard, and pick the hand you want to play: **Listen**, **Left**, **Right** or **Both**. Kanade plays the other hand for you.

- **Wait for me** pauses at each chord until you press the right keys, so you learn the notes before the tempo.
- **Live scoring**: accuracy, streak and score as you play, with a rating for every note.
- **A–B loops** for the bar you keep missing (`Shift L` to set A, then B).
- **Hardest passage**: Kanade finds the most demanding few seconds of a song. Jump there with `Shift H`, or loop it straight from the library.
- **Slow it down** in 5% steps with `[` and `]`, and build back up to full speed.
- **Drag or scroll the falling notes** to move through the song, like scrubbing a video.
- **The screen stays on** while a song plays, also when you only touch the MIDI keyboard.
- **Progress for every song**: best accuracy, fastest clean tempo, times finished, and a gold check once you've mastered it at full speed with both hands.

## A library that knows your music

<p align="center"><img src="docs/screenshots/library.png" alt="The library: every song with its level, length and progress, and a panel rating Clair de lune as Advanced, 7.2 out of 10" width="100%"></p>

Point Kanade at your MIDI folders once. It keeps them up to date as files arrive, and the installer even finds the folders you already have (an existing Synthesia songs folder included).

- **Difficulty ratings** from 1 to 10 for every song, built from **speed** per hand, **stretch**, **leaps**, **chords**, **hand independence**, **reading** and **stamina**, with plain-English notes like "Widest chord: an octave".
- **A mini piano roll** of each song, so you can see its shape before you open it.
- **Listen** to any song from the list before you play it.
- **Sort** by name, level, length or date added, and filter by level.
- **Folders or one big list**: browse folder by folder, or see every song at once.
- **Recently played** and **Favourites**, plus a Resume button on the home screen.
- **Search** titles, original titles and folders (press `/`).

<details>
<summary><b>More screenshots: home screen and folders</b></summary>
<br>
<img src="docs/screenshots/home.png" alt="The home screen: Play, Resume, Settings and recently played songs beside falling notes" width="100%">
<br><br>
<img src="docs/screenshots/folders.png" alt="Browsing the library folder by folder" width="100%">
</details>

## Make it yours

<p align="center"><img src="docs/screenshots/themes.png" alt="Four of Kanade's five themes: Ivory, Amethyst, Velvet and Rosewood" width="100%"></p>

- **Five themes**: Noir (the default black and gold), Ivory, Amethyst, Velvet and Rosewood.
- **Key effects** when a note lands: Bloom, Ripple or Rise, at subtle, normal or vivid strength.
- **Note names** on the falling notes and the keys: letters (C D E) or solfège (Do Re Mi), sharps, flats or both, at any size from 70% to 200%, or turned off. Change them mid-song with the **Aa** button.
- **All 88 keys** or just the song's range, with as much or as little of the music ahead as you like.
- **Note speed** in Settings → Playback shows the time on screen at 100% tempo. At faster tempos you get the same time to read each note. Slow practice keeps its longer, gentler fall.
- **Silent count-in** is off by default. Turn it on in Settings → Playback for a quiet 3–2–1 beside the keys at 50% tempo or slower. It uses the last three seconds before the first note. A shorter lead-in gives a shorter count.
- **Full screen** with `F11`. With window memory on, Kanade remembers the normal size and place and whether you left it maximized or full screen. Closed while minimized, it opens on screen again. If the screen is gone it opens on the main one.

## Install in a minute

<p align="center"><img src="docs/screenshots/installer.png" alt="Kanade Setup downloading the concert grand, 38% done" width="80%"></p>

1. Download **Kanade Setup** from the [latest release](https://github.com/invictus-1/kanade/releases/latest):
   - `Kanade.Setup.<version>.exe`: small. It downloads the pianos (about 1.5 GB) during the install.
   - `Kanade.Setup.<version>.Offline.exe`: everything in one file, for slow or no internet.
2. Run it. Setup finds your MIDI folders, asks about shortcuts and file types, and installs for your account only (no administrator prompt). If your PC lacks Microsoft WebView2 (some Windows 10 PCs do), Setup offers to get it from Microsoft first. That needs internet, also with the offline file.

Windows may warn that the installer is unrecognised, because it isn't code-signed yet. Choose **More info**, then **Run anyway**. Kanade appears in **Apps & features** with its own uninstaller.

### On an Android phone

`Kanade-<version>.apk`, on the same page, is Kanade for phones and tablets with Android 10 or newer. Open it on the phone, and allow the browser to install apps when Android asks.

- Add songs with the **+** in the library: single files, or a folder with everything in it. Kanade keeps its own copies, so the originals stay where they are. Other apps can also open a song with Kanade or share it.
- A song plays with the phone on its side. The buttons go away as soon as it plays, and the small tab at the top brings them back. Play along on the screen's keys, with as many fingers as you like, or on a MIDI keyboard plugged into the phone.
- The phone version has one piano, made smaller from the Accurate-Salamander. It comes with the app, so nothing is downloaded later.

### Updates

Kanade looks on GitHub for a new version every 12 hours (you can turn this off). An update only runs if it carries the 生活 Suite's own signature. **Settings → Updates** installs it in one click and restarts Kanade, keeping your pianos, songs, settings and progress.

### When something goes wrong

**Settings → Problems** lists what went wrong, where and when, with something to try. It never holds names of songs, files or folders, or anything you typed, and Kanade never sends it anywhere. You can copy it as a report, delete it or turn it off.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play or pause |
| `←` `→` | Back or forward 5 seconds |
| `Home` | Back to the start |
| `[` `]` | Slower or faster |
| `Shift H` | Jump to the hardest passage |
| `Shift L` | Set loop A, then B, then clear |
| `Shift W` | Wait for me on or off |
| `Shift 0`–`3` | Listen, left hand, right hand, both |
| `A`–`K` | Play the piano (`W` `E` `T` `Y` `U` for sharps) |
| `Z` `X` | Octave down or up |
| `/` | Search the library |
| `F11` | Full screen on or off |
| `Enter` | Play the selected song |
| `Esc` | Back |

## FAQ

**Is Kanade really free?**
Yes. There's no account, trial or paid tier, and every feature is in the download. If you paid someone for it, the money didn't go to the people who made it: the official copy is here.

**Do I need a MIDI keyboard?**
No. You can watch and listen to any song, and practise on your computer keyboard (`A`–`K` and the row above for sharps), with scoring and "wait for me" just like a piano. A MIDI keyboard gives you real keys, more octaves and touch sensitivity.

**Can I use the MIDI files I already have?**
Yes. Kanade plays standard MIDI files (`.mid`, `.midi`, `.kar`). Add any folder in Settings, or let Setup find them for you. That includes a folder you've been using with Synthesia.

**Does it run on macOS or Linux?**
Not yet. Kanade is Windows-only (Windows 10 and 11, 64-bit) for now.

**Is this made by or affiliated with Synthesia?**
No. Kanade is an independent project. Synthesia is a trademark of its owner, and it's mentioned here only to describe what kind of app Kanade is.

## Part of the 生活 Suite

<a href="https://github.com/invictus-1/Seikatsu/releases/latest"><img src="https://raw.githubusercontent.com/invictus-1/Seikatsu/main/docs/banner.svg" width="100%" alt="Seikatsu: one home for the whole suite"></a>

Kanade is one of the apps in the 生活 Suite. [**Seikatsu**](https://github.com/invictus-1/Seikatsu/releases/latest) is the hub: pick the apps you want, install them together, and update them all from one window. [See the whole suite](https://github.com/invictus-1/Seikatsu).

## Build from source

You need Rust, Node.js, Visual Studio 2022 (C++ workload), CMake, and the pianos in `instruments/`. Build sfizz first using the commands in [engine/build.rs](engine/build.rs). See [the development notes](NEXT-STEPS.md) for the folder layout.

```powershell
npm install
npx tauri dev                      # run the app
pwsh tools/make-installer.ps1      # build the installers into dist-installer/
npm run android                    # the Android app (scripts/android.mjs says what it needs)
node tools/readme-shots.mjs        # retake the README screenshots (needs the preview servers on 1430 and 1431)
```

## Credits

- Accurate-Salamander Grand Piano by the Accurate-Salamander Project (Chisato Yamauchi), from Salamander Grand Piano by Alexander Holm, CC BY 3.0. The phone version has a smaller one made from it (`tools/make_phone_piano.py`).
- Salamander Grand Piano V3 by Alexander Holm, SFZ mapping by kinwie, CC BY 3.0.
- [sfizz](https://sfz.tools/sfizz/), BSD 2-Clause.
- Fonts: Cormorant Garamond, Manrope and JetBrains Mono, SIL Open Font License 1.1, bundled with the app through [Fontsource](https://fontsource.org/).
- Built with [Tauri](https://tauri.app/), React and Rust.

## Licence

Kanade is free software under the [GPLv3](LICENSE) with [additional terms](ADDITIONAL-TERMS.md): use it, change it and share it, but keep the credits, share your source, and don't pass it off as yours. Parts made by others keep their own licences, listed in [THIRD_PARTY.md](THIRD_PARTY.md).

<sub>Keywords: free Synthesia alternative, piano learning app, learn piano with MIDI, falling notes piano, MIDI player with piano roll, MIDI keyboard practice, piano tutor for Windows.</sub>
