//! What can go wrong in Kanade: a number that never changes, where it was, what happened, what to
//! try. These words are all the problem log ever says (see `problems.rs`).

pub const APP: &str = "Kanade";

/// The app's own source files, the only names an entry may give as its place. A test compares them
/// with the folders in `SOURCES`.
pub const FILES: &[&str] = &["difficulty.rs", "dsp.rs", "fast_cores.rs", "lib.rs", "library.rs", "main.rs", "midi.rs", "midi_input.rs", "phone.rs", "player.rs", "problem_list.rs", "problems.rs", "problems_test.rs", "quick_path.rs", "render.rs", "sequencer.rs", "sfizz.rs", "turn.rs", "update.rs", "watch.rs", "window.rs", "words.rs", "words_list.rs"];
#[cfg(test)]
pub const SOURCES: &[&str] = &["src", "../engine/src"];

#[cfg(windows)]
crate::problems! {
    Crash = 1, "Inside Kanade", "Something failed that shouldn't have.", "If it keeps happening, copy the report below and send it to whoever helps you with Kanade.";
    ClosedUnexpectedly = 2, "The last time Kanade was open", "It ended without closing. It crashed, or it was ended from outside, in Task Manager for example.", "If it keeps happening, look for other entries around the same time.";
    Page = 3, "Kanade's window", "Part of the window stopped working.", "Close Kanade and open it again.";
    Screen = 4, "Kanade's window", "The whole window stopped working.", "Press Reload on the page that appears. If it keeps happening, the reset button beside it helps.";

    Sound = 10, "Playing sound", "Windows had no sound output Kanade could use.", "Check that speakers or headphones are connected and picked in Windows' sound settings.";
    SoundBusy = 11, "Playing sound", "The sound part didn't keep up and missed something.", "Close other programs that keep the PC busy.";

    PianoMissing = 20, "Loading a piano", "The piano's files aren't there.", "Run Kanade Setup again. It puts them back.";
    PianoLoad = 21, "Loading a piano", "The piano couldn't be loaded.", "Try the other piano. If both fail, run Kanade Setup again.";

    SongOpen = 30, "Opening a song", "The file couldn't be opened.", "Check that it's still there, and that its drive is connected.";
    SongDamaged = 31, "Opening a song", "The file is damaged, or isn't really a MIDI file.", "Get the file again.";
    SongEmpty = 32, "Opening a song", "The file has no notes to play.", "Try another version of the song.";

    LibraryRead = 40, "Reading the library", "Some files couldn't be read and were left out.", "They may be damaged, or in use by another program.";
    LibrarySave = 41, "Reading the library", "The song list couldn't be saved, so the next start is slower.", "Check that the disk isn't full.";
    LibraryWatch = 42, "Watching the library", "New songs in a folder won't show up by themselves.", "Press Read again in Settings, Library.";

    Keyboard = 50, "Connecting a MIDI keyboard", "The keyboard was found but couldn't be used.", "Close other music programs, then unplug the keyboard and plug it in again.";

    UpdateCheck = 60, "Looking for updates", "GitHub couldn't be reached, or didn't answer properly.", "Check the internet connection, or try again later.";
    UpdateDownload = 61, "Updating Kanade", "The download stopped before it was complete.", "Check the internet connection and try again.";
    UpdateDamaged = 62, "Updating Kanade", "The download arrived damaged, so it wasn't used.", "Try again.";
    UpdateSave = 63, "Updating Kanade", "The update couldn't be saved.", "Check that the disk isn't full.";
    UpdateUnsafe = 64, "Updating Kanade", "The update couldn't be proven to be ours, so it wasn't used.", "Try again later. If it stays, download Kanade from its GitHub page.";
    UpdateStart = 65, "Updating Kanade", "The update's setup couldn't be started.", "An antivirus may have stopped it. Download Kanade from its GitHub page.";

    SettingsSave = 70, "Remembering the window", "The window's size and place couldn't be saved.", "Check that the disk isn't full.";
}

// The same on a phone, in its words: every number means the same in both.
#[cfg(not(windows))]
crate::problems! {
    Crash = 1, "Inside Kanade", "Something failed that shouldn't have.", "If it keeps happening, copy the report below and send it to whoever helps you with Kanade.";
    ClosedUnexpectedly = 2, "The last time Kanade was open", "It ended without closing. It crashed, or it was ended from outside, by Android for example.", "If it keeps happening, look for other entries around the same time.";
    Page = 3, "Kanade's screen", "Part of the screen stopped working.", "Close Kanade and open it again.";
    Screen = 4, "Kanade's screen", "The whole screen stopped working.", "Press Reload on the page that appears. If it keeps happening, the reset button beside it helps.";

    Sound = 10, "Playing sound", "Android had no sound output Kanade could use.", "End other apps that use the sound, then open Kanade again.";
    SoundBusy = 11, "Playing sound", "The sound part didn't keep up and missed something.", "Close other apps, and turn off battery saving while you play.";

    PianoMissing = 20, "Loading a piano", "The piano's files aren't there.", "Check that the phone has about 150 MB free, then open Kanade again.";
    PianoLoad = 21, "Loading a piano", "The piano couldn't be loaded.", "Open Kanade again. If it stays, install it again.";

    SongOpen = 30, "Opening a song", "The file couldn't be opened.", "Add the song again.";
    SongDamaged = 31, "Opening a song", "The file is damaged, or isn't really a MIDI file.", "Get the file again.";
    SongEmpty = 32, "Opening a song", "The file has no notes to play.", "Try another version of the song.";

    LibraryRead = 40, "Reading the library", "Some files couldn't be read and were left out.", "They may be damaged. Add them again.";
    LibrarySave = 41, "Reading the library", "The song list couldn't be saved, so the next start is slower.", "Check that the phone isn't full.";
    LibraryWatch = 42, "Watching the library", "New songs in a folder won't show up by themselves.", "Close Kanade and open it again.";

    Keyboard = 50, "Connecting a MIDI keyboard", "The keyboard was found but couldn't be used.", "Close other music apps, then unplug the keyboard and plug it in again.";

    UpdateCheck = 60, "Looking for updates", "GitHub couldn't be reached, or didn't answer properly.", "Check the internet connection, or try again later.";
    UpdateDownload = 61, "Updating Kanade", "The download stopped before it was complete.", "Check the internet connection and try again.";
    UpdateDamaged = 62, "Updating Kanade", "The download arrived damaged, so it wasn't used.", "Try again.";
    UpdateSave = 63, "Updating Kanade", "The update couldn't be saved.", "Check that the phone isn't full.";
    UpdateUnsafe = 64, "Updating Kanade", "The update couldn't be proven to be ours, so it wasn't used.", "Try again later. If it stays, download Kanade from its GitHub page.";
    UpdateStart = 65, "Updating Kanade", "The update's setup couldn't be started.", "Download Kanade from its GitHub page.";

    SettingsSave = 70, "Remembering the window", "The window's size and place couldn't be saved.", "Check that the phone isn't full.";
}
