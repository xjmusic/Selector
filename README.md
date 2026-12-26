# XJ Selector

Next-level DJ app

1. desktop app, cross-platform distros built from a single codebase
2. manages a music library on local disk
3. plays audio locally
4. connect youtube and/or spotify accounts via app
5. connect beatport account via app
6. choose playlists to sync (youtube or spotify)
7. all records must be manually prepared
  7a. first seen in a synced playlist
  7b. create local record tracking the song with a unique id, linked to the playlist
  7c. find on beatport and automatically purchase and download (with whatever reasonable/required confirmation)
  7d. set metadata for the record's downloaded music file
8. metadata for each record confirms to these axioms 
  8a. the record comprises a series of beats at a given tempo, such that a grid us place fitting the audio perfectly into 1 beat = 1 grid square 
  8b. human expert sets the meter, e.g. 4/4 such that beats comprise repeating groups exhibiting patterns
  8c. human expert labels specific beats as Drops (when that beat is the first of a main section of music) and specific beats as Breaks (when the beat is the first in a segway), approximately a dozen labels in total.
  8d. One of the drops must be labeled the Prime Drop which should be the most excellent and signature drop of the record. The Prime Drop must have at least one Break before it and at least one Break after it. The break preceding the prime drop is always automatically considered the Preprime Break. The break following the prime drop is always automatically considered the Postprime Break
  8e. further insights about the structure of the record are extrapolated from the correlation of 8b,  8c, and 8d.
9. playback is based on a playlist and automatically mixes records overlapping ends based on these axioms
  9a. set a BPM ahead of time and stick to it; all records are pitch-preserving time-stretched to confirm to the target tempo.
  9b. at the start of playback, select the first record at random
  9c. when selecting each next record, exclude the most recently played 50% of the collection. 
  9d. each next record will be selected using the best available methods of analysis (which should be precached as a postprocessing phase of step 8) to avoid dysharmonic or cacphonous combination 
  9e. for each record, the Prime Drop will be played solo (no other record mixed over that moment)
  9f. for each record, the Preprime Break will occur at the exact instant of the Postprime Break of the preceding Record.
  9g. an intelligent 3-band isolating/killswitch equalizer will automatically calibrate to separare each record's frequencies into a logical Low, Mid, and High.
  9i. Between each next record's Prime Drop, transition from the preceding record to the next record, leveraging outputs of steps 9g, 9h, and 8e, such the transition is a choreographed procession of avoiding collision on any one of the three frequency bands of the outgoing and incoming record, e.g.,  surrounding a point of detected especially meaningful low-frequency pattern similarity between outgoing an incoming record, quickly fade out the Low frequencies of the outgoing record, then fade in the Low frequencies of the incoming record, such that we never hear the low frequencies of both record played at the same time. Note that high frequencies are the most forgiving of blending, and the lower the less forgiving.
10. the user interface during playback should be a truly next-gen DJ interface insofar as it showcases  everything aforementioned as prior art, so essentially everything a first gen DJ would do is now automatically done. The surface of this UI is specifically designed for a human being to modify the sounds live. if the human does absolutely nothing, it will still spund excellent. the baseline is perfect DJing. However I want a rich and excitingly touchable framework for the human to see a timeline assembled live moving from right to left (time shown past on the left, future on the right) the view should feature the audio waveform of the record showing the point of playback, as well as 100% of the metadata for each record, and all rivh insights from step 8e, all decisionmaking logic laid bare, all knobs laid bare, so a human can twiddle the knobs of the EQs or hit killswitchesnof effect or pitch dips or scratches or anything we can think of, also modifying the plan the we auto made, like after selecting the next track and deciding where the EQ changes and fades are gonna go, a human should be able to drag all the choices around, ncluding a "reroll" of track selection or manual track selection override, as long ss the next track isn't "locked in" meaning there isn't enough time before it starts playing
11. ability to direct playback to switch to another playlist (mixing a track from preceding playlist into a track from following playlist)

## How it's distributed

XJ Selector comes in two editions, built from this one codebase.

- **XJ Selector**, the full edition: $9.99, paid once, for a lifetime licence. It is coming to Steam, the Microsoft Store and the Mac App Store, at the same price in each. It is not in any of them yet.
- **XJ Selector Demo**, free: everything the full edition does, with a library that holds 10 tracks. It is coming to the same stores.

The page for both is [xjmusic.com/selector](https://xjmusic.com/selector/).

The store is where the full edition is bought, and that is all there is to it: the app has no licence key, no account of its own and no online check. The demo's 10-track library is the only difference between the editions.

- **What counts as a track.** A record with audio. A record without audio (one a synced playlist is waiting on) counts once audio is attached to it, and the six records of the built-in Demo Crate never count.
- **When the demo is full.** An import takes what fits, in folder order, says how many it left out, and copies nothing it has no room for. Removing a track makes room again.
- **The same library in both.** Both editions keep their settings and their library in the same place, so the full edition opens what the demo made, and nothing has to be moved. For the same reason only one of the two runs at a time.
- **A library that already holds more.** The demo opens it whole. Everything in it is shown, plays and can be prepared; nothing more can be added until it is back under 10.

The source is open: this repository is all of it, and anyone can build either edition from it (see "Building it yourself"). XJ Selector uses patented technology, U.S. Patent 10,446,126 (see "Branding and ownership").

## Installing

Install from the store you have it from. The store installs the app, keeps it up to date and removes it; there is nothing to approve and no warning to click through, because a store build is signed for its store.

| Your computer | What it runs |
|---|---|
| Windows 10/11, Intel or AMD, or Windows 11 on Arm | the Windows build |
| Mac with Apple silicon (M1 and later) or an Intel processor | the macOS build |
| Linux, 64-bit Intel or AMD | the Linux build |

Until a store has it, build it yourself (below). Releases up to v0.1.4 also have unsigned builds attached on [github.com/xjmusic/Selector](https://github.com/xjmusic/Selector/releases); a release after that is its notes and the tag to build from.

Settings and your library stay where they are when a newer version replaces an older one, and when the full edition replaces the demo. Removing the app leaves your library folder (`<Music>/XJ Selector` unless you moved it) alone.

### Building it yourself

With Node 22 and pnpm (see "Development"):

```
pnpm install
pnpm dist        # the full edition, for the operating system you are on, into release/
pnpm dist:demo   # the demo edition
```

`pnpm dist:dir` and `pnpm dist:demo:dir` make only the unpacked app, which is quicker. On Windows the installer step fails with "could not open file" if the checkout sits in a very long path (the NSIS compiler is limited to 260 characters); a normal clone location is fine, and the unpacked app is not affected.

| System | Files in `release/` | Then |
|---|---|---|
| Windows | `xj-selector-<version>-win-x64-setup.exe` (and `…-win-arm64-setup.exe`) | Run it; it installs for you only, no administrator rights needed |
| Windows, without installing | `xj-selector-<version>-win-x64.zip` (and `…-win-arm64.zip`) | Unzip and run `XJ Selector.exe` |
| macOS | `xj-selector-<version>-mac-arm64.dmg`, `…-mac-x64.dmg` (and the same as `.zip`) | Open it and drag **XJ Selector** onto **Applications** |
| Linux, any distribution | `xj-selector-<version>-linux-x86_64.AppImage` | `chmod +x` it, then run it |
| Debian, Ubuntu and relatives | `xj-selector-<version>-linux-amd64.deb` | `sudo apt install ./xj-selector-<version>-linux-amd64.deb`; start **XJ Selector** from the app menu or run `xj-selector`; `sudo apt remove xj-selector` removes it |

The demo's files are named `xj-selector-demo-…`, its app **XJ Selector Demo**, and its Debian package and command `xj-selector-demo`, so the two editions install side by side.

**A build you make yourself is not signed**, so the operating system may warn the first time it is opened, above all on another computer than the one that built it. Once past the warning, the app opens normally from then on.

- **Windows.** SmartScreen says *Windows protected your PC*. Click **More info**, then **Run anyway**. (On a PC with *Smart App Control* switched on, Windows 11 blocks unsigned apps outright and offers no Run anyway.)
- **macOS.** Without a Developer ID certificate, package with the ad-hoc overlay, because an Apple-silicon Mac refuses to run code with no signature at all: `pnpm build`, then `pnpm exec electron-builder --mac --publish never --config build/mac-adhoc.yml`. Such an app is not notarised. If macOS says it could not verify the app, on macOS 15 Sequoia and later click **Done**, open **System Settings → Privacy & Security**, and next to *"XJ Selector" was blocked to protect your Mac* click **Open Anyway** (the button is there for about an hour after the blocked attempt); on macOS 14 Sonoma and earlier right-click the app and choose **Open**, twice. Or, from Terminal, once: `xattr -dr com.apple.quarantine "/Applications/XJ Selector.app"`. Use that route too if macOS says the app *is damaged and can't be opened*: it is not damaged; that wording appears when a download mark meets an app that is not notarised.
- **Linux.** Nothing to approve. If the AppImage does not start on a recent Ubuntu, install FUSE 2 (`sudo apt install libfuse2t64`; `libfuse2` before 24.04), or use the `.deb`.

## Development

Prerequisites: Node 22 and pnpm. `packageManager` in `package.json` pins pnpm 9.15.9, which is what CI uses and what pnpm 10 and newer switch to by themselves; `pnpm-workspace.yaml` holds the build-script policy that lets a newer pnpm install without stopping, should that switch be turned off. Dependencies are Electron, React, zustand, Vite (through electron-vite), vitest and TypeScript; there are no native modules.

| Command | What it does |
|---|---|
| `pnpm install` | Installs dependencies. The Electron binary is not part of it: the `electron` package downloads it the first time the app is started (`pnpm dev`, `pnpm smoke`). |
| `pnpm dev` | Runs the app from source with hot reload (electron-vite dev server). |
| `pnpm test` | Runs the unit tests (vitest; pure logic in `src/core`, `src/dsp`, `src/main`, and the renderer's models). |
| `pnpm typecheck` | Type-checks the main/preload code and the renderer code against their own tsconfigs. |
| `pnpm build` | Builds main, preload and renderer into `out/`. |
| `pnpm smoke` | Builds, launches the built app headless on a temporary library and runs the renderer's self-checks (bridge, library, DSP worker, audio worklet, an offline-rendered mix that is measured, a live session, the Perform and Prepare screens, the empty Library and a folder import with tags, junk and duplicates). Exits non-zero on any failed check or renderer console error. |
| `pnpm verify:formats` | Builds, generates a DJ's folder of synthesized tracks in every supported format (needs `ffmpeg` on `PATH`; `scripts/gen-fixture.mjs`), imports it by folder into the built app with its window hidden, waits for the background analysis and checks names, cover art, skip reasons, detected tempo and length against the ground truth. About three minutes. |
| `pnpm verify:memory` | Builds, generates the 10-minute reference crate (`scripts/gen-fixture.mjs --long`: nine formats with their structure as ground truth), imports and confirms it in the built app with its window hidden, plays a session with a Reroll every 15 seconds (and opens Prepare with a cue output half-way, if the machine has a second output), samples the memory of every process every 50 ms, and writes `benchmarks/memory/<date>-<os>.md` with the app window's renderer, the decode helpers and the whole app side by side. Before the session it decodes and prepares every record in a decode helper and in the app window and compares them by SHA-256; a mismatch, or a helper in the app window's process, fails the run. `--minutes <n>` (default 15) for a shorter run; the other options are listed at the top of `scripts/verify-memory.mjs`. Issue #16. |
| `pnpm bench:stretch` | Measures the time-stretcher's plan (`planStretch`) and overlap-add (`synthesizeStretch`) on 10-minute records in Node: plan size, plan time, synthesis cost per output frame from a Float32 and an Int16 source. With `SELECTOR_STRETCH_CRATE=<dir>` (a crate from `scripts/gen-fixture.mjs <dir> --long`, decoded by `ffmpeg`) it also checks that the split matches the pre-split stretcher sample for sample on every record and reports the Int16 SNR. Results in `benchmarks/stretch/README.md`. Issue #16. |
| `pnpm bench:worklet` | Builds, plays three decks in the built app's real AudioWorklet (each pushed to 2x with a loop roll, a 44.1 kHz record on the output's rate) and times every `process()` call from Chromium's own trace: per render quantum p50, p99 and max against the quantum's budget, and any `processorerror`. Fails when p99 is 25% of the budget or more. `--throttle 1,4,6` also runs under DevTools CPU throttling, `--sources int16,float32,stretched` compares what the decks hold. Issue #16; results in `benchmarks/worklet/`. |
| `pnpm dist` | Builds and packages installers of the full edition for the current platform with electron-builder (`pnpm dist:dir` for an unpacked app only). |
| `pnpm dist:demo` | The same for the demo edition, "XJ Selector Demo" (`pnpm dist:demo:dir` for an unpacked app only): builds with `SELECTOR_EDITION=demo` and packages with `build/edition-demo.yml` (`scripts/dist-edition.mjs`). |

Seven environment variables exist for tests and tooling: `SELECTOR_USER_DATA=<dir>` puts settings, secrets and the default library in that folder instead of the real ones; `SELECTOR_SMOKE=1` runs the self-checks and exits (`pnpm smoke` sets both); and `SELECTOR_SMOKE_NO_AUDIO=1`, which only has an effect together with `SELECTOR_SMOKE=1`, keeps the audio engine from opening an output and runs it on its simulated clock, as on a machine without an audio device (`SELECTOR_SMOKE_NO_AUDIO=1 pnpm smoke`). Without it the engine probes the audio clock and falls back to the simulated one only when that clock stands still. On the simulated clock the live-session checks still run, but the meters, the worklet effects and the Prepare audition are not checked. `SELECTOR_HIDDEN=1`, which only has an effect together with `SELECTOR_USER_DATA`, runs the app as usual but never shows its window, for scripts that drive it over the DevTools protocol (`scripts/verify-formats.mjs`). `SELECTOR_MEMORY_PROBE=1`, also only together with `SELECTOR_USER_DATA`, makes the renderer install the memory probe that `scripts/verify-memory.mjs` drives the session through and samples memory with. `SELECTOR_MEMORY_TIER=low` (or `standard`), only in a smoke run or together with `SELECTOR_USER_DATA`, forces the tier of the renderer's audio-memory budget instead of choosing it from the machine's memory, to test or measure the low tier on a large machine (`node scripts/verify-memory.mjs --tier low`). `SELECTOR_STRETCH_CRATE=<dir>`, read only by `pnpm bench:stretch`, adds the bit-exactness and Int16 checks on a reference crate in that folder. Help → Diagnostics… shows the budget, its tier and what is held against it.

Three more are read when the app is built, not when it runs. `electron.vite.config.ts` checks them, refuses a value it does not know, and bakes them into the main process, the preload script and the renderer, so a build is one edition for good. `SELECTOR_EDITION` is `full` (the default) or `demo`: the demo is "XJ Selector Demo", whose library holds 10 tracks (`src/shared/edition.ts` is the one place that says what an edition is). `SELECTOR_STORE` is empty (the default: a build for no store) or `steam`, `microsoft-store` or `mac-app-store`: it decides where the demo's "Get the full version" button leads (the store's own page once that store's id is filled in in `src/shared/edition.ts`; until then, and in a build for no store, [xjmusic.com/selector](https://xjmusic.com/selector/)). `SELECTOR_SIGNAL_KEY` overrides the stream key in `src/main/usage.ts` for a build that should report to another stream; that key is empty, so no build reports anything today (see [Usage reporting](#usage-reporting)). The build writes its edition and store to `out/main/edition.json`, which `scripts/check-asar.mjs` and `scripts/smoke.mjs` read. `pnpm smoke` against a demo build runs the demo's own three checks (`boot`, `edition`, `edition-limit`) and says why: the full self-test imports more than the demo holds.

Without the override, settings and secrets live in the per-user application data folder named after the product — `%APPDATA%\XJ Selector` on Windows, `~/Library/Application Support/XJ Selector` on macOS, `~/.config/XJ Selector` on Linux — the same folder whether the app runs from source or from an installed package. Both editions use that folder, and the same default library. The library of a new installation is created in `<Music>/XJ Selector` and can be moved under Settings. (The npm package, the `window.selector` bridge, the `selector-media://` scheme and the `SELECTOR_*` variables keep the short internal name.)

## Using XJ Selector

On first launch two short welcome pages say what kind of DJing this is (non-stop, record to record; XJ Selector does the beatmatching and the blend, you play on top) and what the three steps are. **Get started** (or `Enter`) opens the Library, which is empty and is one big place to put your music; dropping a folder onto the welcome works too. **Help → Show Welcome** shows them again.

**The built-in tutorial.** Until you have heard your first automatic transition, a 40 px guide bar at the top of every screen says what to do next ("2 of 5 · Prepare your first record…"), with a button that takes you there from another screen, and one highlight sits on the exact control to use, sometimes with a short note beside it that compares it to what you know from Serato (× tucks the note away). The five steps are import, prepare one record, prepare three, start a session, and watch the first transition, and each is ticked off by what you actually did, never by clicking the tutorial. During the first session the bar follows the music: the next record is chosen, it locks in, the mix (with the low swap highlighted on the timeline), done. Then it says *You've had the full XJ Selector experience*, suggests a kill and a Reroll or fade drag to try, and goes away once you press Done or stop the set (never mid-set, so nothing moves under your hands). Tips point at a control without covering it, and clicks go through them. **Help → Show Tutorial Tips** switches it off and on (the bar's `⋯` menu also has *Hide all tutorial tips*, which asks first and says how to bring them back) and **Help → Resume Tutorial** brings it back where you are; steps you have already done are ticked at once. Progress is kept in `settings.json`. Upgrading from v0.1.0 with a library you have already played from does not walk you through the beginner steps.

1. **Library — import your music.** Drop a folder or files anywhere on the window (on any screen), or use **Add music…** (*Add files…* `Ctrl/Cmd+O`, *Add folder…* `Ctrl/Cmd+Shift+O`, also in the File menu). Folders are searched to any depth. The first time, you are asked where your music should live: **left where it is** (the library only remembers where each file is, as Serato and rekordbox do, and uses no extra disk space) or **copied** into the library folder. The answer is remembered and can be changed in Settings → Library or from the *Add music…* menu; either way your originals are never changed, moved or deleted. A folder becomes a local playlist of the same name, loose files go into a playlist called "Imports", and anything added while a local playlist is showing goes into that playlist. Title, artists, album and cover art come from the file's tags (ID3v2.2–2.4 and ID3v1, WAV `LIST/INFO` and `id3` chunks, AIFF `ID3` chunks, FLAC and Ogg Vorbis comments, MP4 atoms), and from the file name where there are none. A banner shows progress with a **Cancel** button, and afterwards says what was imported and, file by file, what was skipped and why: not audio, empty, damaged, in a format that cannot be played, or already in your library (the same file is never copied twice; the message names the record it matched). A playlist file (`.m3u`, `.m3u8`, `.pls`) is reported as a playlist that is not imported yet: import the folder its tracks are in.

   **Music left where it is.** A record whose file stays in your own folder plays, is analysed and is prepared like any other. What is different:

   - *A drive that is not connected.* Its records stay in the Library, marked **Drive not connected**, and are left out of sets, with the reason, until the drive is back; they then return by themselves, also mid-set. Records already loaded on a deck keep playing, because a deck holds its audio in memory.
   - *A file you moved or renamed.* The record is marked **File missing**. **Find missing files…** asks for a folder and finds each file by its sound, not its name, so a renamed or retagged file is found too; **Locate file…** on a record does the same for one file. Importing the folder the files moved to also finds them. The grid, the labels and the confirmation are kept.
   - *A file you edited elsewhere.* Fixing a tag in another program, or setting a cue in Serato, changes nothing here: the audio is the same, so the analysis and your preparation stay, and Serato's cues are read again. Replacing the audio itself (another master, another encode) counts as new audio: the record must be checked and confirmed again.
   - *Before a gig.* **Copy into library** on a record (or **Copy into library instead** right after an import) takes a checked copy, so the set no longer depends on a stick. The original stays where it is.
   - *What may be read.* Only audio files inside folders you added music from on this computer are ever read. A library opened on another computer asks you to allow its folders (**Allow a folder…**) first.
   - Files on a Windows network share (`\\server\share`) are copied even when files are left in place. Beatport purchases and the demo records always live in the library.

   **Coming from Serato?** Serato DJ saves your beat grid, hot cues and saved loops inside each file, and XJ Selector reads them at import (MP3, AIFF, WAV, FLAC and M4A; not Ogg). A record that has them says so in the Library ("5 Serato cues"). In Prepare your cue points become suggested Drops and Breaks, and the tempo of your Serato grid is offered beside the detected one when they differ. A cue on a bar line marks a section even where the sound does not change: where it turns into a Drop it suggests a Drop, anywhere else a Break, which is where the record is mixed in or out. A cue named "drop", "chorus", "break", "verse", "intro"… is taken at its word, a cue's name becomes the label's, and a Drop with a cue on it is the first candidate for the Prime Drop. They are suggestions like any other: nothing is confirmed for you. Cue positions are put on the nearest beat of the grid here, because Serato's MP3 timeline can sit about 50 ms away from ours. Serato's files are never changed. A record imported before this was read gets its cues when you import the same file or folder again (nothing is copied twice).
2. **Library — analysis.** Each imported record is analysed in the background: tempo, key, loudness and length appear in its row as it finishes, and a line above the table counts the batch ("Analysing your music — 4 of 13"). A file that cannot be decoded says *Can't read file* with the reason; *Try analysing again* is in its row menu. A tempo or key found in the file's tag is shown as a hint beside the detected one, never used in its place. A file shorter than 12 bars is marked *too short to mix*.
3. **Prepare** — open a record by double-clicking its row (or `Enter`, or its **Prepare** button). A beat grid is suggested from the analysis, and so are Drops and Breaks, drawn dashed with a `?` until you touch or confirm them. A strip at the top walks through four steps, each with one button: **1 Check the grid** (press `Space` and listen to the click on the kick; the grid panel says "Steady tempo · locked" or "Check this grid"; the step is ticked only by a few beats heard with the click on or by **Grid sounds right**, and comes back after any change to the grid), **2 Mark your favourite part** (click the overview strip to drop the playhead in the drop you would play this record for, then press `P`: that Drop becomes the Prime Drop and the Breaks either side of it become the Preprime and Postprime Breaks; `P` pressed in the intro, before any label, takes the most likely signature drop and jumps there), **3 Check the breaks** (drag them if they are off; Breaks that are still suggestions wait for **Breaks sound right**. A Break is any part with less going on than the Drop, which in hip-hop is often a verse), **4 Confirm** (`Ctrl/Cmd+Enter`), which opens the next unprepared record unless you turn that off. When the suggestions are right that is four actions a record. Nothing is ever confirmed for you. Everything can still be done by hand: `D` and `B` mark a Drop or a Break at the playhead, **Suggest again** and **Clear suggestions** redo or remove the draft, and the Check panel says what is still missing. Editing a confirmed record withdraws the confirmation until you confirm again. Typing a tempo more than 1% away from the grid's (a correction, such as 174 for a detected 116) keeps every label on its place in the audio and finds the beats again at the new tempo; when the file's tag names another tempo, **Use tag BPM** does the same with it. The detector itself uses a tag tempo to choose between half, double and 2:3 readings of the same pulse.
4. **Perform** — pick a playlist and a target tempo and press Start. Before the first session the tempo is set to the one that suits most of the playlist. Pre-flight names the record it will open with, drawn at random from records you have checked by ear and that sit within ±6% of their own tempo; **Another opener** draws again. Records that are analysed but not prepared yet can be signed off together with **Accept suggestions for N records**: each gets its detected grid, the suggested Drops and Breaks and the most likely Drop as its Prime Drop, and is marked *not heard* (in the Library, on its deck and in Prepare) until you open it and confirm it by hand; records whose tempo wavers, whose tag disagrees with the detected tempo or whose drop is unclear are left for you, with the reason. Under the tempo a suggestion says which whole BPM brings the most records within the stretch limit (Settings, ±10% by default), which the automatic selection keeps to: a record further away is listed as too far from the tempo and can still be picked by hand; on its deck a stretch over 8% shows in the warning colour. The keyboard (`Q W E` kills and the rest) plays the deck marked **KEYS**, the one whose bass is heard: during a blend that stays the outgoing record until the low swap. Enter in the manual pick field plays the first match; a pick that would be stretched more than 15% asks first. Records already played this session are picked only when nothing else fits, and a warning says when the playlist is running low. A **short record** chip says when the next record will lock in less than 30 seconds after this one plays alone. The timeline scrolls right to left; the next record, why it was chosen, and every fade of the coming transition are shown. Until the next record is locked in you can **Reroll**, pick another record by hand, or switch to another playlist; fade handles on the timeline can be dragged at any time before they play. Each deck has EQ knobs, kill switches, filter, echo, fader, pitch dip/push, brake, echo out, loop rolls and a scratch strip; momentary effects slip back into place when released. `?` lists the keyboard shortcuts.

**Formats.** MP3, WAV, AIFF, FLAC, M4A (AAC) and OGG (Vorbis) are imported, decoded and analysed; this is checked on generated files by `pnpm verify:formats` (see "Status"). **Apple Lossless (ALAC) in `.m4a` cannot be played** and is refused at import with a message saying so: convert it to AIFF, FLAC or WAV. A record needs one constant tempo.

No files to hand? **Try the demo crate** in the empty Library (the empty Prepare and Perform screens offer the same records) creates a "Demo Crate" playlist of six synthesized records, already prepared. Open **Perform**, press **Start**, and it mixes by itself.

The rail follows the work: **Library** (`Ctrl/Cmd+1`), **Prepare** (`2`), **Perform** (`3`), then **Connect** (`4`) and **Settings** (`5`). In the Library a record is *To prepare* until you have confirmed its grid and markers, then *Prepared*; a record that came from a synced playlist and has no file yet is *No audio*.

Buying as you go is optional: under **Connect** you can link YouTube, to sync your YouTube Music playlists and liked songs, and Beatport (see below). The Beatport card says in plain words what happens to the sign-in, and the Beatport window's title bar shows the address of the page it is on (a lock and the host), since the window has no address bar. Spotify is hidden from new users, because it grants public apps to large organisations only; someone who already set up a developer app of their own keeps its card. Every track of a synced playlist becomes a record without audio, linked to its playlist; choose *Find on Beatport* on it, or attach a file yourself. Disconnecting YouTube takes what was read from it out of the library, as YouTube's developer policy asks: the synced playlists and the records without audio go, and records with audio (or a purchase waiting to be attached) stay, without their YouTube link and thumbnail. The app asks first, with the numbers. Records already in the library go into a local playlist with **Add to playlist** (tick rows and use the selection bar, or the row menu), and come out of one with *Remove from this playlist*.

**Audio output.** *Settings → Audio* (`Ctrl/Cmd+,` opens Settings from anywhere; the item is in the application menu on macOS and at the end of *Edit* elsewhere) lists the output devices with a **Test tone** and the sample rate and latency the device reports. The same picker is in the Perform pre-flight panel and in the master bar while a session plays; switching there interrupts the sound for a moment and nothing else. The choice is remembered by device, with its name as a fallback. If the chosen device is unplugged, playback continues on the system default, a notice says so (also in the session log), and the device is used again when it is back. A second device (headphones on another sound card) can be chosen as the **Cue output (Prepare)**: the Prepare audition then plays there, also while a set plays on the main output. Without one the audition shares the main output and is silent during a set, with a notice saying why. There is no MIDI controller mapping yet: keyboard and mouse only.

**Starting a session.** While the pre-flight panel is on screen the audio output is opened and the first two records of the session are loaded ("Loading the first 2 records… 40%"), so Start begins at once; leaving the screen without starting lets them go again. The first record of a session does not play its whole Preprime Break, since there is nothing to mix out of: it starts 8 bars before its Prime Drop (`OPENING_RUN_UP_BARS` in `src/core/session.ts`), or on the break if that is shorter, and the log says so. Stop asks for confirmation only once a session has played for ten seconds. The window's size and position and the screen, playlist and record you were on are restored at the next launch.

### Spotify and YouTube developer apps

**YouTube with XJ Music's own app.** A build made with `MAIN_VITE_YOUTUBE_CLIENT_SECRET` set (in `.env.local` on a developer's machine, or in the environment of the store builds, which are made outside this repository) signs in with XJ Music's Google client (`src/main/providers/oauth/builtIn.ts`): the YouTube card has only a Connect button. Every store build needs it: the card is shown to everyone, and in a build without it the card says it cannot connect (the build prints a warning when `SELECTOR_STORE` is set). Until Google has verified the app, its sign-in shows an "unverified app" warning and is limited to 100 people in total, so verification has to be finished before a store build goes live. Someone who set up a client of their own keeps using it.

Spotify has no official app: it grants public access only to large organisations, and asking each DJ to register a developer app is not a consumer experience. Its card is shown only to someone who already set one up.

For reference, this is how those developer apps are set up. The redirect URIs are fixed and must be registered exactly as written (the Connect screen shows them with a copy button to someone who has one):

| Service | Where | Redirect URI to register | What to paste into XJ Selector |
|---|---|---|---|
| Spotify | developer.spotify.com → Dashboard → Create app (Web API) | `http://127.0.0.1:43821/callback` | Client ID (no secret; PKCE is used) |
| YouTube | console.cloud.google.com → enable "YouTube Data API v3" → OAuth consent screen → Credentials → OAuth client ID | `http://127.0.0.1:43822/callback` | Client ID and, if Google issued one, the client secret |

Sign-in opens your browser; the app listens on that loopback port only while a sign-in is in progress. Scopes requested: Spotify `playlist-read-private playlist-read-collaborative`, YouTube `youtube.readonly`. From YouTube the app lists music only: a playlist is listed when at least a third of its first ten videos are in YouTube's Music category (one that cannot be judged is listed), and **Liked songs** is the account's liked videos narrowed to that category. Saved albums and other people's playlists saved to a YouTube Music library are not available through the YouTube Data API. Spotify answers the Web API only when the account that owns the developer app has an active Premium subscription; an app on the Personal tier (formerly development mode) can only read playlists you own or collaborate on, and any account other than the owner's must be listed under the app's User Management. For YouTube, publish the Google project's OAuth consent screen (Audience → Publish app, "In production"): left in "Testing", Google ends the sign-in every 7 days. The Connect screen walks through each step. Tokens are stored encrypted with the operating system's keychain (the Connect screen warns when that is unavailable).

### Beatport

Beatport has no public purchase API, so acquisition is an assisted flow. *Find on Beatport* opens a Beatport window inside the app on a search for the record. You sign in, choose the right version, **buy it and start the download yourself**; XJ Selector never clicks, types or submits anything on the page. Buying a track does not download it: the row reads **Buy and download it in Beatport** until the file arrives (in the Beatport window, *My Beatport → Downloads*). The next file downloaded in that window is captured, copied into the library and attached to the record.

You can also buy a whole cart and download it in one go. Any file downloaded in the Beatport window goes to the record without audio that its name plainly is, whether or not *Find on Beatport* was used on it, several at a time: the name must hold every significant word of the record's title, and one of its artists too when the title is a single word; a name that fits two records equally goes to neither. A zip archive is unpacked and each track in it placed the same way; tracks that match no record are saved to `<library>/downloads` and a message says so.

If a download for the record you used *Find on Beatport* on cannot be attached automatically (a zip that cannot be read, say), or its file name shares no word with the record's title or artists, it is kept in `<library>/downloads` and the Library shows a banner to attach it with one click; the offer survives a restart and moves with the library. A download that matches no record, with no record waiting, gets the usual save dialog. Closing the XJ Selector window closes the Beatport window too.

## Architecture

```
src/shared/     types.ts (domain model), ipc.ts (the bridge contract), grid.ts — no runtime dependencies
src/core/       pure domain logic: structure validation and insights, harmony, low-pattern similarity,
                selection, transition planning, SessionPlanner (owns the plan and the decision log)
src/dsp/        pure DSP: decode (WAV/AIFF), tempo and grid detection, key, loudness, band calibration,
                LR4 3-band split, pitch-preserving time-stretch (a plan plus an overlap-add), Int16 PCM, waveform,
                demo-track synth
src/main/       Electron main process: library store (atomic JSON + audio files on disk), settings,
                secrets, IPC handlers, the selector-media:// protocol, providers (Spotify, YouTube, Beatport)
src/preload/    exposes window.selector (the SelectorApi of src/shared/ipc.ts); decoder.ts: the decode
                helper's preload (MessagePort plumbing only)
src/renderer/decoder/  the decode helper's page: decodes (and prepares decks) in a short-lived hidden window
src/renderer/src/
  audio/        DSP Web Worker client, decode, background analysis service, demo records
  engine/       MixEngine: AudioContext clock, deck AudioWorklet, isolator/effects graph, automation
  session/      SessionController: drives MixEngine from SessionPlanner in real time; the session store
  prepare/      Prepare screen (waveform workbench, step strip, grid, meter, markers and their suggestions, check)
  perform/      Perform screen (timeline, decision panel, deck strips, log)
  screens/      Library (import, records table), Connections, Settings
  state/, components/, styles/   stores, shared widgets, design tokens (the XJ music palette and type)
  assets/       the XJ symbol and the bundled Roboto / Roboto Mono fonts
scripts/smoke.mjs   launches the built app headless and collects the self-check result
scripts/gen-fixture.mjs, verify-formats.mjs   generate a DJ's folder in every format and verify import and analysis on it
scripts/verify-memory.mjs, memory-report.mjs  measure the renderer's memory through a session (benchmarks/memory/)
```

**Decoding.** Every `decodeAudioData` of the app runs in a decode helper: a hidden, sandboxed window started for one job and destroyed after it (`src/main/deckBuilder.ts`, `decoderWindow.ts`, `src/renderer/decoder/`, protocol in `src/shared/decoder.ts`). One runs at a time, deck preparation first, then Prepare's audition, then the analysis; each launch waits briefly for free memory against the decode's predicted size, and a helper that crashes or hangs ends its job with an error, not the app. A deck is decoded, cut and stretched in the helper (a WAV or AIFF deck reads and decodes only its window, by range, as in step 4) and only the stretched deck comes back over a MessagePort, so Chromium's decoder working memory (0.5–1.1 GB for a ten-minute record) never lands in the window that plays the set. When no helper can be started at all, the app window decodes itself, as before, and logs it (issue #16, step 4b).

**Playback model.** Every record is prepared ahead of time, in a decode helper process, for the session's target tempo with a pitch-preserving time-stretch, so one record beat equals one master beat. A deck holds the played window of the record as 16-bit samples with a scale per 1,024 frames, plus the stretch plan (where each grain of the stretched audio comes from); the deck's AudioWorklet synthesises the stretched audio from them as it plays, a few blocks of 256 frames at a time, so a ten-minute record takes about half the memory a pre-rendered Float32 deck did. The next record's deck is prepared 128 beats (about a minute) before its transition, or the lock lead plus 32 beats if that is longer, rather than as soon as it is chosen: a Reroll before then costs no preparation, and the renderer holds one deck for most of each record. Decks are AudioWorklet players pinned sample-accurately to one AudioContext clock: a record's Preprime Break is placed on the previous record's Postprime Break, its Prime Drop plays alone, and the per-band gains of both decks follow the planned transition. Live effects (pitch dip, scratch, brake, loop roll) are rate and position manipulations with *slip*: on release the deck is exactly where it would have been, so the automatic mix stays aligned whatever the human does. The plan (plays, transitions, selection decisions, log) is owned by `SessionPlanner` in `src/core`; the renderer's `SessionController` prepares decks ahead of time, applies the plan to the engine, and reports the playhead back.

| README | Where it is implemented |
|---|---|
| 1 desktop app, one codebase | Electron + electron-vite; `src/main`, `src/preload`, `src/renderer`; `pnpm dist` (electron-builder) |
| 2 library on local disk | `src/main/store/LibraryStore.ts` (+ `atomicFile.ts`, `audioFiles.ts`; `audioLocation.ts` and `audioKey.ts` for files left where they are), `src/main/media.ts` |
| 3 plays audio locally | `src/renderer/src/engine` (MixEngine, `deck.worklet.ts`, `graph.ts`) |
| 4 Spotify / YouTube accounts | `src/main/providers/oauth/*`, `spotify.ts`, `youtube.ts`, `connections.ts`; `screens/connections` |
| 5 Beatport account | `src/main/providers/beatport.ts`, `beatport/rules.ts` |
| 6 choose playlists to sync | `src/main/providers/sync.ts`; `screens/connections/RemotePlaylists.tsx` |
| 7a–7b records from playlists | `sync.ts` → `LibraryStore` (records with sources and playlist links) |
| 7c acquire from Beatport | `beatport.ts`, `beatport/capture.ts`; Library record menu and the kept-downloads banner |
| 7d, 8a–8d preparation | `src/renderer/src/prepare/*`; validation in `src/core/structure.ts`; suggested Drops and Breaks (a draft, never confirmed for the human) in `src/core/suggest.ts` |
| 8e structure insights | `src/core/structure.ts`, `src/core/insights.ts`; Prepare verdict panel, Perform deck strips |
| 9a target tempo, time-stretch | `src/dsp/stretch.ts`, `engine/prepare.ts`, `audio/dsp.worker.ts` |
| 9b–9d selection | `src/core/selection.ts`, `harmony.ts`, `similarity.ts`; analysis precached by `audio/analysisService.ts` with `src/dsp/analyze.ts` |
| 9e–9f Prime Drop solo, break on break | `src/core/timeline.ts`, `transition.ts`, `session.ts`; executed by `engine/automation.ts` and the deck worklet |
| 9g 3-band isolator | `src/dsp/bands.ts` (per-record crossovers), `src/dsp/filters.ts`, `engine/graph.ts` |
| 9i transition choreography | `src/core/transition.ts` (per-band moves, low swap on the most similar bar) |
| 10 the performance surface | `src/renderer/src/perform/*`, `session/controller.ts`, `session/store.ts` |
| 11 switch playlist mid-session | `SessionPlanner.switchPlaylist`, `SessionController.switchPlaylist`; Perform decision panel |

(The README has no 9h.)

## Usage reporting

XJ Selector can send a few anonymous usage numbers to Signal, Outright Mental's own first-party analytics service, and only after the person has said yes to a question the app asks once. [PRIVACY.md](PRIVACY.md) says exactly what is asked, what is sent (every field), what is never sent, and how to switch it off.

- **No build reports anything today.** Reporting needs the public key of the app's Signal stream, `SIGNAL_STREAM_KEY` in `src/main/usage.ts`, and it is empty. A build without a key, and any run that is not a packaged app (`pnpm dev`, `pnpm test`, `pnpm smoke`), has no reporting client at all: nothing is counted, asked, written or sent, and Settings › Privacy says *This build does not report usage.*
- **Off switches**, whatever was answered: the environment variable `SIGNAL_DISABLE=1`, the argument `--no-telemetry`, or an empty file named `signal-disable` in the configuration folder.
- **Where it is.** `.signal/` is what the app counts, and `src/main/signal/catalog.mjs` is generated from it. `src/main/usageReporting.ts` holds the one client, in the main process (the window's Content-Security-Policy allows no connection out, and that is unchanged); the window can only name events from the closed list in `src/shared/usage.ts`. `src/renderer/src/usage/` is the question and Settings › Privacy. `vendor/signal/` is Signal's client, vendored unchanged and held to its checksums by `src/main/signal/vendor.test.ts`.

## Branding and ownership

XJ Selector is an XJ music product. XJ music is the property of Outright Mental Inc. © 2026 Outright Mental Inc.

XJ Selector uses patented technology: U.S. Patent 10,446,126.

- **Symbol and icons.** `build/brand/xj-symbol.png` is the XJ ribbon symbol, the icon artwork of the XJ music workstation from [github.com/xjmusic/xjmusic](https://github.com/xjmusic/xjmusic). `node scripts/make-icon.mjs` resizes it, with no dependencies, into `build/icon.png` (macOS: inset tile with rounded corners), `build/icon-square.png` (Linux: edge to edge), `build/icon.ico` (Windows exe, installer and uninstaller: 16–256 px, each size resampled from the artwork) and `src/renderer/src/assets/xj-symbol.png` (the mark in the app's rail and under Settings → About); `node scripts/make-icon.mjs --check` confirms the committed files are exactly what the source produces (a unit test runs it). The app also gives every window it opens the icon at run time (`src/main/appIcon.ts`) and sets the Windows AppUserModelID to the `appId`, so the XJ icon shows when running from source too, where the executable is Electron's own.
- **Look.** `src/renderer/src/styles/tokens.css` follows the XJ music workstation's default theme: neutral greys, white type, XJ blue (`#2aa7d0`) as the only accent.
- **Type.** Roboto and Roboto Mono are bundled in `src/renderer/src/assets/fonts/` under the Apache License 2.0 (`LICENSE-Roboto.txt` in that folder). The licence text ships with every binary as `licenses/LICENSE-Roboto.txt` in the app's resources folder (`resources/` next to the executable on Windows and Linux, `XJ Selector.app/Contents/Resources/` on macOS).

## Status

### v0.3.0 at a glance

v0.3.0 is about getting from the playlists you already have to records you can mix. Sound, decoding, analysis and playing are as in v0.2.0. Checked by 2,060 unit tests (2 skipped) and 33 self-checks in the built app.

- **YouTube with one Connect button** (#42): XJ Music's own Google sign-in, music playlists and liked songs only. Described under "Using XJ Selector" and "Spotify and YouTube developer apps".
  - **Verified by hand, on Windows:** a real account was connected and its playlists synced, in a development build.
  - **Not done yet:** Google has not verified the app, so sign-in shows a warning and is limited to 100 people; no store build has been run with the client secret.
- **Disconnecting YouTube removes what was read from it** (#45).
  - **Verified by automated checks**, and in the running app with a simulated connection. **Not verified:** disconnecting a real signed-in account.
  - **Not done yet:** access removed on Google's side does not remove the synced data by itself.
- **Beatport downloads attach themselves to the record their name matches** (#42), several at a time and from a zip.
  - **Verified by hand, on Windows:** real purchases were attached to the right records.
- **Spotify is hidden from new users** (#42); a developer app someone already set up keeps working.

### v0.2.0 at a glance

v0.2.0 gets XJ Selector ready for the stores. Sound, decoding, analysis and playing are as in v0.1.4. Checked by 2,016 unit tests (2 skipped) and 33 self-checks in the built app.

- **Two editions** (#43): the full edition and the free demo, whose library holds 10 tracks. Described under "How it's distributed".
  - **Verified by automated checks:** unit tests that no way of adding music (a folder import, a single file, audio attached to a waiting record, a track found on Beatport) puts an eleventh track into a demo library, that the Demo Crate never counts, and that a library over the limit is opened whole and never reduced. Both editions are built and packaged on every change, and `scripts/check-asar.mjs --edition` fails a package whose code and packaging disagree. A self-check starts the built demo and fills its library.
  - **Not verified:** no store build has been made, and the Mac App Store configuration has not been built or started; macOS and Linux were packaged on CI runners only.
  - **Not done yet:** no store lists either edition. In the Mac App Store's sandbox a track left where it is cannot be read again after a restart (the app keeps no security-scoped bookmark yet), and the demo's library is not shared with the full edition there.
- **Usage reporting, opt-in** (#43): described under "Usage reporting" and in [PRIVACY.md](PRIVACY.md). The stream key is empty, so this version counts nothing, asks nothing and sends nothing.
  - **Verified by automated checks:** nothing is written or sent before a yes; a no keeps only the no; no client without a packaged build and a key. A packaged Windows build with a test key was started by hand as far as the question and a no.
  - **Not verified:** a yes against the real service; suspend and resume on a real sleep.
- **A release is its tag and notes** (#43): no binary is attached from this version on (see "Releasing").

### v0.1.4 at a glance

v0.1.4 is about bringing the collection you already have. Sound, decoding and memory are as in v0.1.3. Checked by 1,813 unit tests (2 skipped) and 30 self-checks in the built app.

- **Serato import** (#39): beat grid, cues and loops are read from the files at import.
- **Keep files where they are** (#13, first part): the choice between leaving files in place and copying them, asked once and remembered; drives coming and going; missing files found by content; tag edits told from new audio; *Copy into library*. Described under "Using XJ Selector", step 1.
  - **Verified by automated checks:** unit tests of the whole life of a referenced record, including that nothing in the DJ's folder is changed (compared byte for byte and by time stamp) through delete, detach, attach, copy and moving the library; that a `library.json` cannot make the app serve a file outside the folders the DJ pointed at, a file that is not audio, or a file behind a link; and that the audio fingerprint survives a retag in MP3, WAV, AIFF, FLAC and M4A. A self-check in the built app adds a folder in place, analyses a record from where it is, and copies it into the library afterwards.
  - **Not verified:** no real USB stick was unplugged (a missing drive was simulated by moving folders); nothing was tried on macOS or Linux beyond the unit tests in CI; no file tagged by Serato itself was used, only files built to Serato's format.
  - **Not done yet:** a drive that comes back under another letter or name is found by *Find missing files…*, not by itself; no list of drives in the sidebar; no watched folders; no "free up space" for libraries imported as copies; Ogg files have no tag-independent fingerprint, so a retagged Ogg file counts as new audio; mapped network drives are not told from local ones.

### v0.1.3 at a glance

v0.1.3 is about sound quality and decoding MP3 more lightly (#23, part of #16 step 5).

- **Decks are converted to the device's rate at Chromium's quality.** Every deck whose audio is at another rate than the device's is converted once while it is prepared, in the decode helper (`src/dsp/resample.ts`: a 32-tap windowed sinc). v0.1.2 converted WAV and AIFF while playing with the deck's 4-point interpolator, which on 44.1 kHz audio at 48 kHz lost 0.4 dB at 10 kHz, 2 dB at 16 kHz and 3 dB at 18 kHz.
- **MP3 is decoded by streaming.** An in-house demuxer and WebCodecs decode only the part a deck can play. Files it cannot place on Chromium's timeline exactly go to Chromium's decoder, logged.
- **Verified by automated checks:** 1,748 unit tests (2 skipped) and 28 self-checks in the built app.
  - `pnpm verify:decode` (21 MP3 files) shows that every file it streams is Chromium's decode to the sample, and that the risky kinds are refused.
  - The same check compares a converted MP3 deck with a v0.1.2 deck at 48 kHz: 0 samples of offset, level within 0.001 dB, difference 73.6–85.4 dB below the music. The deck's 4-point interpolator gave 14–30 dB.
- **Measured:**
  - **Decode helper's peak for a ten-minute MP3:** 942 → 678 MB on macOS, 570 → 414 MB on Windows, 505 → 379 MB on Linux (nightly runner highs).
  - **WAV and AIFF on a 48 kHz device:** up to 608 MB, against 490 MB, because the helper holds the converted span too.
  - **App window:** unchanged, every lock-in ready. Detail in `benchmarks/memory/README.md`, step 5a.
- **Not verified:** nobody has listened to it; the comparison above is by measurement.
- **Known limitations:**
  - Prepare's audition still uses the deck's 4-point interpolator when the rates differ.
  - A refused MP3 is remembered only for the session.
  - M4A, FLAC and Ogg are still decoded whole by Chromium (#28).

### v0.1.2 at a glance

v0.1.2 is about staying light and steady through a long set (issue #16). The app window's renderer now meets every memory target of #16 on Windows, macOS and Linux: decoding moved into a short-lived helper process, decks hold 16-bit samples plus a stretch plan, and the next record is prepared about a minute before its transition. The next record is ready at every lock-in, because Reroll and the manual pick now close 8 s before it (#32). Prepare can audition during a set on machines with 8 GB or less, and an audition seek is a cross-fade with no silent gap (#29). The steady growth while the window is hidden or minimised (#34) or with reduced motion on (#35) is fixed; a small residual remains (see "Known limitations"). Folder import keeps the first copy of a duplicate in folder order (#31), and every window shows the XJ icon (#18). The detail is in "v0.1.2: memory" below; in short:

- **Verified by automated checks** on every pull request: 1,693 unit tests (2 skipped), and `pnpm smoke`, which runs 27 self-checks in the built app headless, both on a real audio clock and on the simulated one (`SELECTOR_SMOKE_NO_AUDIO=1`; figures from #35). New since v0.1.1 among them: the decode helper's process isolation, `deck-source` (the audio null and SNR gates), `memory-budget` (the app window at most 700 MB with an audio device, the audio-memory ledger empty within 2 s of Stop) and `codec-support` (every supported format decodes; also run on its own in the packaging job on Windows, macOS and Linux). Every night `verify:memory` plays a 15-minute set three times on each of the three systems, and every week a 5-hour soak (see below).
- **Measured** on one Windows 11 workstation (15-minute `verify:memory`) and on the hosted runners every night: the app window's median is 155–205 MB and its peak at most 447 MB on every system, against 533 MB and 1,698 MB in v0.1.1 (tables below).
- **Not verified:**
  - **Nobody has listened to it.** The sound is judged by the gates below: 0 differing samples on the Float32 path, at least 88 dB SNR on the 16-bit path, 0 samples of lag, no new discontinuities.
  - **The low-memory tier on a real 8 GB laptop.** It runs every night on the 7 GB macOS runner, and was measured on a 64 GiB workstation told to use it (`SELECTOR_MEMORY_TIER=low`).
  - A soak of a shown, drawing window (every soak so far used a hidden one). The redraw when a hidden or minimised window comes back is unit-tested, not checked by eye.
  - **The audition giving the decode slot back to a set's next deck** (#32) has run in unit tests only. The decision panel's closed choice (Reroll and the manual pick disabled in the 8 s before a lock-in, with the reason) was not looked at on screen.
  - Everything under "Not verified" in v0.1.1 still holds: real records, live services, macOS and Linux run by a person, hardware.
- **Known limitations:** decoding a ten-minute M4A record needs about 1.2 GB (Windows) to 1.5 GB (macOS) in the helper for a second or two, so the whole app's peak is still about 1.0 GB (Linux runner) to 1.7 GB (the Windows workstation), counted by private memory (#28). A residual growth remains: over 12 hours on the workstation 1.15 ± 0.43 MB/h for the renderer (0.92 ± 0.07 less the app's audio), and 0.77–1.75 MB/h less the app's audio over 5 hours on the runners, whose 1 MB/h gate on the renderer's own slope is red within its noise (#2). Prepare's audition, opened while the set needs the memory (a transition), can wait for it: 15.7 s once in 12 hours. The 8 s before a lock-in is fixed, not adaptive: a preparation slower than that still misses. v0.1.1's known limitations still apply, except the note about memory.

### v0.1.2: memory (issue #16)

**Measured** with `pnpm verify:memory`: 15 minutes at 126 BPM on the 10-minute reference crate, a Reroll every 15 s, Prepare opened once mid-set with a cue output. Windows 11 (i9-14900HX, 64 GiB), private bytes, MB = 10^6 bytes. The v0.1.1 row is the step-1 baseline (`benchmarks/memory/2026-12-15-windows.md`); the v0.1.2 row is the "after" run of #35 (`benchmarks/memory/2026-12-16-windows-step10f-after.md`, run with one soak alongside).

| | renderer median | p95 | peak | time above 500 MB | decode helper peak | whole app median | whole app peak |
|---|---|---|---|---|---|---|---|
| v0.1.1 | 533 MB | 770 MB | 1,698 MB | 75.4% | (decoded in the renderer) | 1,073 MB | 2,308 MB |
| v0.1.2 | 194 MB | 272 MB | 445 MB | 0.0% | 1,188 MB | 508 MB | 1,699 MB |
| #16 target | ≤ 400 MB | | ≤ 700 MB | ≤ 1% | not a target | not a target | not a target |

In the steady state, with nothing being decoded or prepared, the renderer holds 194 MB (median): the deck audio (72 MB, one deck most of the time) and 120 MB of everything else. The peak is Prepare's audition (173 MB) on top of the decks. A decode happens in a short-lived helper process; its spike, for a second or two, is 1,184–1,188 MB for an M4A record, 568–631 MB for FLAC, MP3 and Ogg, and 288–478 MB for WAV and AIFF (#32's runs). That and the GPU process (median 182 MB, peak 554 MB in the run above) are why the whole app's peak is still about 1.7 GB on this machine. Bringing those down is the follow-up issue #28.

**Gated:**

- **Every pull request** (`pnpm smoke`, in CI's smoke job on Linux, which is still informational, not required). The self-checks fail when the renderer passes a 1,200 MB tripwire during the smoke run, when the `memory-budget` check's own session takes the renderer over 700 MB (with audio; reported only without), when the ledger is not empty within 2 s of Stop, or when a decode helper ever shares the app window's process. They run both with an audio device and without one (`SELECTOR_SMOKE_NO_AUDIO=1`). Other smoke checks render and decode test records in the renderer on purpose, so the run's peak (841–907 MB) is not a set's. The audio gates also run here: a null test of exactly 0 differing samples on the Float32 path, at least 88 dB SNR on the 16-bit path, and 0 samples of timeline lag. The packaging job runs `codec-support` on all three systems.
- **Every night** (`.github/workflows/nightly-memory.yml`) on Windows, macOS and Linux, and on demand. The job runs the self-checks without an audio device, a deck worklet CPU budget (p99 per render quantum under 25% of the quantum), and the 15-minute `verify:memory` three times. It fails when the peak of the three runs' renderer medians is over 400 MB plus a fixed 10% tolerance (440 MB, as #16's test plan asks, because hosted runners are noisy), when any run's peak is over 700 MB or its time above 500 MB over 1%, when a lock-in finds the next deck not ready, or when an audio-memory wait lasts over 10 s. Each run also re-measures the decode helper's peak per format against the estimate its free-memory gate launches on (`predictSpikeBytes` in `src/main/deckBuilder.ts`) and flags, without failing, a drift above 20%. The helper and whole-app figures are reported next to the renderer's, not gated. The figure gated is private bytes on Windows, resident anonymous memory (`RssAnon`) on Linux, and on macOS the app window's own private footprint, which it reads itself.

**On the CI runners** (the nightly job dispatched on #35's branch at 6ce9583, run 49764828303, 3 × 15 minutes per runner, every gate passed):

| runner | renderer median, each run | renderer peak, each run | decode helper peak | whole app peak | lock-ins ready |
|---|---|---|---|---|---|
| Windows Server (16 GB) | 184–187 MB | 258–265 MB | 1,183–1,186 MB | 1,521–1,531 MB | 9 of 9 |
| Ubuntu (16 GB) | 155–158 MB | 381–388 MB | 682–692 MB | 963–1,075 MB | 9 of 9 |
| macOS (7 GB, low tier) | 205, 201, 201 MB | 447, 436, 447 MB | 1,459–1,466 MB | 2,969–3,048 MB | 9 of 9 |

The whole-app figure on macOS is not comparable: only the app window has a private figure there; every other process is counted by its working set. On macOS the time above 500 MB was 0.0% in all three runs. How the nightly got here:

- **The lock-in gate** failed on its first run (run 49653911253, step 10b): in two of three Windows runs and one of three macOS runs, one lock-in found the next deck still preparing. Every miss examined in #32 was a Reroll accepted less than 5 s before the lock-in, whose preparation could not finish in time. Since #32 the choice of the next record closes `CHOICE_LOAD_LEAD_SEC` (8 s) before the lock-in; 8 s is the slowest preparation of a ten-minute record seen on any machine (4.8 s, Vorbis on the 7 GB macOS runner) plus two thirds. A set's deck that is needed within 64 beats also takes the decode slot back from Prepare's audition.
- **The spike estimate** (#33, step 10e) is per platform and per format, derived from 584 measured preparations and at least 3% above every one of them (table and derivation in `benchmarks/memory/README.md`). On the dispatched run 49687938381 no preparation on any OS needed more than its estimate.
- **The macOS time above 500 MB** (2.2% in one run of 49687938381, medians 297, 254 and 329 MB) is gone since #35: those medians differed by what the renderer kept after Prepare closed, and that step no longer appears.

**Soak** (`.github/workflows/soak.yml`, weekly and by hand, on all three systems; `node scripts/verify-memory.mjs --soak`): the set plays for hours with a Reroll every 30 s, sampled every 10 s, and fails when the renderer grows 1 MB/h or more after a warm-up (the slope of the per-minute medians), peaks over 700 MB, misses another target above, or when the audio-memory ledger is not back to 0 within 2 s of Stop. #16 asks for 12 hours; a hosted job is stopped at 6 hours, so the workflow soaks for 5 with a 30-minute warm-up, and the 12-hour figure has to come from a bench machine (`--hours 12`, the default).

The first soaks (75 minutes, `benchmarks/memory/2026-12-15-windows-soak-75min.md`) grew 22 ± 16 MB/h. Two causes were found and fixed:

- **A hidden or minimised window (#34, step 10d).** The soak's window is hidden, and since the page is still told it is visible (background throttling is off, for the set's clock) it went on rendering frames that are never presented, each keeping its timing record (Chromium's long-animation-frame and paint timing) for ever. A DJ who hides or minimises the window mid-set would see the same. Now nothing is rendered while the window is hidden or minimised: the main process tells the page, the Perform frame loop stops and the app's root skips its rendering. Over 2.5 hours on this machine the renderer less the audio the app holds grew 17.3 ± 0.4 MB/h before and 2.2 ± 0.4 MB/h after (`benchmarks/memory/2026-12-16-windows-step10d-soak-*.md`).
- **Reduced motion (#35, step 10f).** The hosted macOS and Windows runners prefer reduced motion, and the app answered that with a 1 ms transition on every element, which starts a transition at every style change rather than switching them off. Behind the hidden window's skipped rendering none of them finished; each kept its element and asked for a frame at every vsync. Reproduced on this machine by emulating the preference (15.4 ± 1.1 MB/h). Reduced motion now switches transitions and animations off. Three other things that drew into a hidden window were fixed with it: the tutorial's coach mark re-measured itself every other frame (a ResizeObserver loop, in a shown window too), the welcome's animated picture, and Prepare's canvases. The harness now closes the first-launch welcome as a DJ would.

On the runners over 5 hours (run 49764819175, at 6ce9583; `benchmarks/memory/2026-12-16-{windows,macos,ubuntu}-step10f-soak-after-ci.md`):

| | Windows | macOS | Linux |
|---|---|---|---|
| renderer less the app's audio | 0.77 ± 0.07 MB/h (unchanged app: 13.50) | 1.75 ± 0.50 MB/h (9.48) | 1.37 ± 0.36 MB/h (1.87) |
| renderer | 1.69 ± 1.48 MB/h | 1.02 ± 1.60 MB/h | 1.26 ± 1.54 MB/h |
| renderer median / peak | 194 / 266 MB | 212 / 457 MB | 164 / 384 MB |
| time above 500 MB | 0.0% | 0.0% | 0.0% |
| lock-ins ready | 67 of 67 | 66 of 66 | 67 of 67 |
| ledger back to 0 after Stop | 0.1 s | 0.1 s | 0.1 s |

The "unchanged app" figures are a 2-hour diagnosed run before #35 (run 49743181459). **The soak job is still red:** its gate is the renderer's own slope against 1 MB/h, and on all three runners that slope is within one standard error (about ±1.5 MB/h) of 1 MB/h, and on macOS and Linux also of 0, so it can fail with no real growth; the gate was not relaxed. Less the app's audio, Windows meets the 1 MB/h target and macOS and Linux do not. On this machine (2.5 hours, `benchmarks/memory/2026-12-16-windows-step10f-soak-after*.md`) the renderer less the app's audio grew 2.77 ± 0.30 MB/h, and 2.94 ± 0.29 MB/h with reduced motion emulated; the renderer itself −0.19 ± 5.49 and 0.05 ± 5.53 MB/h. That residual is `malloc` and Oilpan, not attributed further.

**12 hours on the workstation** (`node scripts/verify-memory.mjs --soak --hours 12 --gate`, main f2fec22, Windows 11, i9-14900HX, 64 GiB, hidden window, standard tier; `benchmarks/memory/2026-12-17-windows-soak-12h.md`): a Reroll every 30 s and Prepare opened every 30 minutes with a cue output. After the one-hour warm-up the renderer grew **1.15 ± 0.43 MB/h**, and less the audio the app holds **0.92 ± 0.07 MB/h**, under the 1 MB/h target; the hourly medians went from 200 MB (hour 1) to 214 MB (hour 12). Median 211 MB, p95 286 MB, peak 453 MB (Prepare's audition), 0.0% of the time above 500 MB; lock-ins 160 of 160; the ledger back to 0 0.1 s after Stop. The decode helper grew 0.96 ± 0.86 MB/h and the whole app 0.85 ± 1.01 MB/h. The gate reports a miss on two counts: the renderer's own slope (1.15 MB/h, within one standard error of 1 MB/h), and one Prepare audition that waited 15.7 s for memory while the set needed it (the 10 s wait limit counts Prepare's waits as well as the decks'; no deck waited more than 1.8 s). The owner closed #16 with this residual measured; the rest of the growth is tracked in #2.

**Found by the nightly job and fixed:**

- On macOS, `os.freemem()` counts only free pages, about 100 MB on a 7 GB runner with gigabytes reclaimable. Every decode waited out its free-memory gate (up to 30 s) before starting.
- On the low-memory tier, a ten-minute record decoded for grid nudges was kept even though it alone was larger than the tier's limit. The engine's over-budget check now also tells apart an analysis the policy lets go over the limit (a record larger than the whole budget, with no set playing) from a load that should have waited.
- On macOS, the working set counted shared framework pages: the app window read 1.4 GB the whole time. The window now reports its own private footprint.
- The measurement scripts could attach to a decode helper's page instead of the app window (both are `index.html`) and wait forever.
- On macOS the renderer seemed to peak at 1.1–1.7 GB in three runs, each time after 15 s without a memory sample, as a decode helper finished. The figures match the window's working set, not its footprint. The footprint read (a Chromium memory dump) could hang, the sampler waited for it, and a sample without the footprint was counted by its working set. The read is no longer waited for, and such a sample is left out. (A start time-out for the decode helper that counted wall time was suspected first; it now counts awake time, which is harmless but was not the cause.)
- On the 7 GB macOS runner the spike estimate was too low for MP3 (+25%) and Ogg (+22%) in run 49631583308, so the gate let those decodes start on less free memory than they used. Fixed by the per-platform estimate above.

### v0.1.1 at a glance

v0.1.1 is about the first run of someone who has never seen XJ Selector: a welcome and a built-in tutorial, your own music first (folder import, tags, visible analysis), preparing a record in four actions with suggested Drops and Breaks, a choice of audio output, a fast and strong first sound, and two rounds of fixes from first runs by professional DJs. The sections below give the detail for each part; in short:

- **Verified by automated checks** on every pull request: 1,292 unit tests, and `pnpm smoke`, which runs 21 self-checks in the built app headless (bridge, library, DSP worker and worklet, a measured offline mix, a live session, audio output, the welcome and tutorial, Perform, Prepare, accepting suggestions, the empty Library and a folder import with tags, junk and duplicates), both on a real audio clock and on the simulated one (`SELECTOR_SMOKE_NO_AUDIO=1`).
- **Seen in the packaged app** (`pnpm dist:dir`, which also passes the self-checks in both modes) on Windows 11 on a fresh profile, driven by script with mouse and keyboard events and read from screenshots at 1100×700 and 1440×900: welcome → a 12-track folder in six formats dropped on the window (imported in 0.6 s, analysed in 22 s) → three records prepared with the step strip → a session of four automatic transitions with the tutorial following along → *Hide all tutorial tips* → a relaunch that came back on the same screen with the tips still hidden → **Help → Show Tutorial Tips** (its menu item triggered from the main process, not clicked by hand) brought them back.
- **Not verified:**
  - **Nobody has listened to it.** Every statement about the sound (transitions, the low swap, the time-stretch, a cue output) comes from measurements of rendered audio and the engine's state, not from ears.
  - **Real records.** Every file imported, decoded and analysed so far was synthesized. Commercial releases, files tagged by iTunes, Rekordbox, Traktor or Mp3tag, and tempo detection on real music (a real 174 BPM drum & bass file in particular) are untested; the suggested Drops and Breaks were tuned and measured on synthetic arrangements only.
  - **Live services.** Spotify, YouTube and Beatport have never been contacted; their flows are tested against fakes.
  - **macOS and Linux.** The app has only been run by a person on Windows 11. On macOS and Linux it is built and its package checked on CI runners, and the v0.1.0 release built every package, but nobody has started it there. The Windows installer has not been run through an install and uninstall.
  - **Hardware.** Unplugging a real audio interface mid-set, and the native file and folder pickers on macOS and Linux, were never tried.
- **Unsigned builds.** No build is signed with a real certificate or notarised; see "Installing" for what that means on first launch.
- **Known limitations:** Apple Lossless (ALAC) cannot be played; every import is a copy into the library folder (no "keep files where they are"); one tempo per session and per record; no MIDI controller mapping and no headphone pre-listening in Perform (a cue output serves Prepare only); the renderer's memory peaked around 1.1 GB for under a second when a compressed record was prepared during a transition (changed in v0.1.2: the app window now peaks under 500 MB; see "v0.1.2: memory" above).

### Checks carried over from v0.1.0

**Verified by automated checks** (`pnpm typecheck`, `pnpm test`, `pnpm smoke`):

- Unit tests of the domain logic, DSP, library store, provider clients (against recorded/fake HTTP), and the session controller (against a fake engine, including 50 consecutive transitions).
- In the real built app, headless: library and settings round trips through the bridge; the DSP worker and deck worklet load from the production `file://` build under the Content-Security-Policy; an offline render of a two-record mix through the real engine, measured: beat alignment within 3 ms, no simultaneous low band, the Prime Drop solo; a live session on a real AudioContext with reroll, override, playlist switch and a move edit; the Perform and Prepare screens against a running session.

**Audio formats, verified on generated files** (`pnpm verify:formats`, Windows 11, ffmpeg 7.1 encoders; a folder of twelve synthesized tracks of 3 to 7 minutes plus junk, imported by folder into the built app and analysed by its background queue):

| Format | Title, artist, album | Cover art | Tempo detected | Result |
|---|---|---|---|---|
| MP3 320 kbps CBR, ID3v2.3 | from tags | shown | exact | pass |
| MP3 V0 VBR, ID3v2.4 | from tags | shown | exact | pass |
| MP3 128 kbps mono, no tags | from the file name | — | exact | pass |
| AAC 256 kbps `.m4a`, iTunes atoms | from tags | shown | exact | pass |
| FLAC 16-bit/44.1 kHz, Vorbis comments | from tags | shown | exact | pass |
| FLAC 24-bit/96 kHz | from tags | — | exact | pass |
| WAV 16-bit/44.1 kHz, no tags | from the file name | — | exact | pass |
| WAV 24-bit/48 kHz and 16-bit/44.1 kHz, `LIST/INFO` | from tags | — | exact | pass |
| AIFF 16-bit/44.1 kHz, `ID3` chunk | from tags | shown | exact | pass |
| AIFF 24-bit/48 kHz (`.aif`), Cyrillic names | from tags | — | exact | pass |
| OGG Vorbis q6, 48 kHz | from tags | — | exact | pass |
| Apple Lossless (ALAC) `.m4a` | | | | **not supported**: refused at import with a message |

"Exact" means within 0.05 BPM of the tempo the track was synthesized at (every one came out to two decimals), and each decoded length was within 0.25 s of the source. In the same run a cover image, a text file and a playlist file were reported as not audio, a zero-byte `.mp3` as empty, an HTML page named `.mp3` as damaged, a second copy of a track as already in the library, and `.DS_Store` / `Thumbs.db` were passed over without a word; importing the folder a second time copied nothing. The tag reader is also unit-tested on hand-built files of every container, including ID3v2.2, unsynchronised ID3v2.3, ID3v1, the WAV `id3` chunk and Ogg Opus, and on truncated and corrupted input. Not covered: Ogg Opus and raw `.aac` decoding (their tags and recognition are tested; their decoding is left to Chromium and was not run through the format check), and MP4 files whose `moov` atom is larger than 24 MiB.

**Import and Library at size, measured** (same machine, built app): a folder of 500 small WAV files (65 MB, in ten subfolders) was imported in under a second with 32 writes of the library index and a longest gap between frames of 133 ms; with 1,000 records the table keeps at most about 35 rows in the document, and scrolling, sorting and searching each completed within two frames of the 30 frames per second the test window ran at. The background queue then analysed all 1,000 six-second clips, about 0.11 s each, with every tempo right.

**Verified by hand-driven runs of the built app** (scripted real mouse and keyboard input, screenshots; Windows 11): first launch → demo records → Library → Prepare (un-confirm, re-confirm) → a nine-minute session of twelve records with reroll, manual override, a dragged fade handle, reset to auto, kills, filter, pitch dip/push, brake, scratch, loop roll, echo out, a playlist switch into records imported from WAV files on disk and prepared by keyboard, navigation to other screens and a window resize while playing, and stop. The renderer console stayed empty, memory did not grow over the session, and CPU use returned to near zero after stopping.

**Not verified:**

- **Nobody has listened to it.** Every statement about the sound comes from measurements of rendered audio and from the engine's state, not from ears.
- **Live services.** Spotify, YouTube and Beatport were never contacted: the OAuth flow, playlist listing and sync are tested against fakes built from the providers' documentation, and the Beatport flow (sign-in detection, download capture) is tested with a fake download. Expect to find differences on first contact.
- **Packaging beyond Windows.** Packaging is configured in `electron-builder.yml`, and `scripts/check-asar.mjs` verifies that a package holds only the built app (`package.json` and `out/**`, including the bundled fonts and the XJ symbol), not sources or `node_modules`, and that the Roboto licence text lies beside it. On Windows 11 the unpacked app (`XJ Selector.exe`, which passes the same self-checks as `pnpm smoke`), the portable zip and the NSIS installer were built locally; the installer itself was not run through an install and uninstall. The macOS and Linux packages are built on CI runners (`ci.yml` builds the unpacked app on all three systems, and the Distro workflow built every release file of v0.1.0) and have not been started by a person on those systems. No build has been code-signed with a real certificate or notarised.
- **Real records.** Every file that was imported, decoded and analysed was synthesized: the format check above uses generated tracks with a steady four-on-the-floor kick, which is the easiest case for tempo detection. Commercial releases, files written by other encoders and taggers (iTunes, Rekordbox, Traktor, Mp3tag), tempo detection on real music, and memory use while analysing a large library of full-length records are unmeasured.

**Known limitations:**

- A record must have one constant tempo; there is no support for tempo changes or drifting grids.
- The target tempo is fixed for a session; changing it takes effect at the next start.
- The low bands of two records are never overlapped (9i), so every transition has a moment without bass: the outgoing bass closes over an eighth of a beat (raised cosine) and the incoming bass opens over the next eighth, fully up on the bar line. Both are at zero at the hand-over point and their sum is below half level for an eighth of a beat, about 60 ms at 126 BPM, placed in the tail of the outgoing record's last kick. These figures follow from the fade laws in `src/core/transition.ts`; whether the gap is audible has not been judged by ear. Mids and highs cross at equal power and do not dip.
- Loop roll repeats the beats that follow the moment it is engaged. Scratching has no spin-on after release. Records with more than two channels play their first two.
- Background analysis pauses while a session is preparing or playing (opening a record in Prepare still analyses it).
- If the next record cannot be made ready in time the current one keeps playing and the transition is compressed or the record skipped; if nothing can replace it there can be silence after the current record ends. Both are reported in the log. A compressed transition never runs past the incoming record's Prime Drop (9e); a deck that only comes on at or after its Prime Drop cuts the outgoing record on the spot and fades in over one beat.
- A record deleted from the library (or un-confirmed) while it is the next one is replaced before its transition starts. If nothing else in the playlist can replace it, or it is already playing or mixing in, it plays on from its prepared deck; the log says so, and Perform then shows it as a removed record without its title.
- 7c asks for automatic purchase and download. Beatport offers no purchase API, so this is an assisted flow: XJ Selector opens the search and captures the download, and the purchase itself is made by you in the Beatport window (see "Beatport" above).
- Migration of libraries written by pre-release builds is limited to two things, done when the library is opened: analysis keys in the old `N:<grid>` form are rewritten to the current `vN:<grid>` (so prepared records are not analysed again), and a record that has an analysis but no musical key gets the key from its analysis. Nothing else about older library formats is converted.

### v0.1.1: audio output, start-up and memory

**Verified by automated checks:** unit tests for the output device model (listing, matching a device by id then by name, the unplugged case), loading the first records ahead of Start and replaying the random first pick, the prepared-audio cache limits, which decoder a file goes to, and the window placement on missing monitors. In the built app (`pnpm smoke`): the devices are listed; a chosen device that is not connected is remembered and shown as missing while the system default is used; the engine opens on the chosen output and reports its sample rate and latency; with more than one output the open context is moved to another and back with the sample rate unchanged (skipped on a machine with one output); pre-flight loads the first two records, lets them go when the screen is left, and Start takes them over.

**Measured in the built app** (Windows 11, one machine, a fixture library of 3.5 to 7 minute files in MP3, M4A, FLAC, Ogg, WAV and AIFF; nothing here was judged by ear):

- *Start to first sound.* v0.1.0: 1.9 s on the first Start after launch, median 1.07 s after that. Now: median 0.18 s (9 runs, 0.17–0.20 s) once pre-flight says the first two records are loaded, and 1.0–1.5 s (3 launches) when Start is pressed the instant the Perform screen opens, before anything is loaded; that case depends on which record the random first pick lands on.
- *Memory of the renderer process* (private bytes, sampled every 150 ms) in a session over six seven-minute records (two MP3, one M4A, two WAV, one AIFF) with a Reroll every 15 seconds, which prepares a new record each time:

  | | median | 95th percentile | time above 500 MB | peak |
  |---|---|---|---|---|
  | v0.1.0, 2.5 minutes, 9 rerolls | 406 MB | 645 MB | 28% | 1,105 MB |
  | now, 10 minutes, about 35 rerolls | 293 MB | 391 MB | 3.0% | 1,136 MB |

  What changed is how long memory is held, not the highest point. Preparing a record used to leave several 160 MB buffers waiting 5–20 seconds for the garbage collector; they are now returned within the same second. Preparing a WAV or AIFF record adds 100–230 MB for under a second (v0.1.0: about 560 MB). **The peak is not lower**: preparing an MP3, M4A, FLAC or Ogg record still adds 450–500 MB for about 0.9 s inside Chromium's decoder, and when that falls into a transition (three decks loaded) the process passed 1.1 GB for a moment in v0.1.1. Between preparations a session sat at 270–390 MB. (These are v0.1.1's figures; see "v0.1.2: memory" for the current ones.)

**Not verified:**

- **Unplugging a real device.** The fallback to the system default, the notice and the return to the device were exercised with a device id that does not exist and by switching between the outputs of one machine while a session played (the clock ran on and the log recorded each switch); nobody pulled a USB interface out during a session, and the watchdog that moves a stalled output to the system default has never fired on real hardware.
- **Sound through the chosen device.** Routing was checked by what the AudioContext reports as its sink, not by listening to the device.
- macOS and Linux: the output picker, the Settings menu item and the window placement were only run on Windows.

**Known limitations added or made visible by this work:**

- The mix plays on one output. A cue output only serves the Prepare audition (see "v0.1.1: first-run fixes"); there is no pre-listening of the next deck in Perform.
- The context keeps the sample rate of the device it was first opened on. Moving to a device that runs at another rate works (Chromium converts at the output), and the rate shown under the picker is the context's.
- MP3, M4A, FLAC and Ogg are decoded by Chromium, which for under a second needs several times the size of the decoded record (measured: 450–640 MB for seven minutes) and cannot be told to use less. WAV and AIFF are decoded by the app's own decoders in a worker and need about a third of that.
- A view restored at launch is the one last saved by the page; after a crash or a forced kill the last few seconds of navigation can be missing.

### v0.1.1: first-run fixes (round 1)

What two professional DJs ran into on a first run, and what changed. **Verified by automated checks** (unit tests, and `pnpm smoke` in the built app): accepting suggestions refuses doubtful records with the reason and lands the Prime Drop on the record's real drop (`quick-accept` smoke check); a record accepted unheard opens in Prepare with its grid step not ticked; the Prepare steps tick only when heard or said to be right (`prepare` smoke check); every deck control is on screen or can be scrolled to at 1100×700 and seven larger windows (`perform` smoke check); selection leaves out records beyond the stretch limit and says when half or double time would fit; the target tempo suggestion; key-clash transitions keep mids and highs together for at most two bars and say so in the Why panel; the keyboard plays the deck whose bass is heard until the low swap; the filter reads in Hz; a corrected BPM keeps labels on their audio; the tag tempo chooses between related readings of the pulse; fade edits are logged in bars.

**Seen in the built app** on a fresh profile at 1100×700 and 1440×900 with a 12-record fixture crate: *Accept suggestions* prepared the crate in about half a second, and every Drop and Break it placed was within 0.1 s of where the fixture's sections start (a record open in Prepare was left, with that reason); `P` from the intro took the suggested drop at bar 81; typing 186 for a 124 record kept the labels within 0.1 s of their audio and typing 124 again restored them exactly; Enter in the manual pick field played the first match; after Stop the last session's log sits above the not-playable list.

**Not verified:** a real 174 BPM drum & bass file (the 2:3 tie-break is unit-tested on the reading logic and on a synthesized half-time case only); sound through a second device as cue output (the routing was checked by what the audio context reports, not by listening); anything on macOS or Linux.

**Not done, and why:**

- *Unconfirmed records play on their own.* README 7 asks for every record to be prepared by a human; instead there is the one deliberate **Accept suggestions** action, and its records say they were not heard.
- *MIDI controllers and a headphone cue in Perform.* Out of scope for this round; the welcome says "keyboard and mouse only for now". The cue output covers checking records in Prepare during a set.
- *"Keep files where they are" at import.* Every record's audio lives in the library folder, which is what makes moving the library, re-analysis and the duplicate check safe; a reference mode touches all of that and is left for a later version.
- *Existing analyses keep their detected tempo.* The tag tie-break applies to records analysed from now on; a record analysed before keeps its grid until it is analysed again, and Prepare offers **Use tag BPM** meanwhile.
- *A short record still locks in early.* The lock lead (Settings) is what the engine needs to load the next record in time; the **short record** chip now says when the window to change it is under 30 seconds.

### v0.1.1: first-run fixes (round 2)

What a second pair of first runs by professional DJs found, and what changed. **Verified by automated checks:** the chosen audio output survives a relaunch (a unit test that fails without the fix, and a smoke step that runs two device refreshes at once); the low swap is placed by low-end energy and never cuts an outgoing kick to swap into a kickless break; a transition never runs past the outgoing record's Postprime Break into its next Drop (Prepare warns when that break is short); the opener is drawn from records checked by ear and within ±6% of their own tempo; records already played go last; a hand pick stretched more than 15% asks first; a file under 12 bars is marked too short to mix; Perform fits a 1100×700 window (`perform` smoke check).

**Seen in the built app** on fresh profiles at 1100×700 and 1440×900: import, preparing three records, pre-flight with **Another opener**, the live surface with a held kill, and the Library table.

**Not done, and why:**

- *A tempo journey and automatic half/double time.* README 9a sets one tempo per session; automatic half or double time needs grid-multiplier work in the engine. A hand pick far from the tempo is confirmed first, and a poor low match is named in the Why panel.
- *Restarting the tutorial at step 1.* The tutorial follows facts about your library and sessions, so the menu item is **Resume Tutorial**, which is what it does.
- *Records outside the stretch limit are not taken back in automatically* when a playlist runs low; the running-low warning offers **Accept suggestions** instead.
- The playlist's best tempo is adopted automatically only before the first session, and only while the tempo is still the default 126 BPM.

## Releasing

A release here is a tag and its notes. Pushing a version tag verifies the code at the tag and publishes the GitHub Release of that tag with its notes (`.github/workflows/release.yml`). No binary is built or attached: the builds people install are made from the tag for the stores (see "How it's distributed"), outside this repository, which holds no signing credential and no store credential.

1. Bump `version` in `package.json`, write the release notes as `docs/release-notes/v<version>.md` (what is new for someone opening the app, known limitations), commit, and get both onto `main`. (Builds take their version from `package.json`, so the workflow refuses a tag that disagrees with it.)
2. Tag and push:
   ```
   git tag v0.2.0
   git push origin v0.2.0
   ```
   Publishing a release with a new tag in the GitHub UI does the same thing, because it pushes the tag.
3. Watch the **Release** run under the repository's Actions tab. It verifies (typecheck, unit tests, a build of each edition), then creates the release. Its body is `docs/release-notes/<tag>.md` followed by GitHub's generated list of pull requests (a prerelease such as `v0.2.0-rc.1` falls back to `docs/release-notes/v0.2.0.md`; with no file, only the generated list). If a release already exists for the tag, it is kept as it is.

The tag must be `vMAJOR.MINOR.PATCH`, optionally with a prerelease suffix; anything else fails the run in its first step. A suffix (`v0.2.0-beta.1`) makes the release a GitHub *prerelease*, and such a tag may carry the version it leads to (`0.2.0`) in `package.json`.

**What a tag has to build.** Whoever builds from a tag, a store pipeline or you, uses these and nothing else:

| Build | Code | Package |
|---|---|---|
| Full edition | `pnpm build` | `electron-builder --config electron-builder.yml` |
| Demo edition | `SELECTOR_EDITION=demo pnpm build` | `electron-builder --config build/edition-demo.yml` |
| Full edition, Mac App Store | `SELECTOR_STORE=mac-app-store pnpm build` | `electron-builder --mac --config build/mas.yml` |
| Demo edition, Mac App Store | `SELECTOR_EDITION=demo SELECTOR_STORE=mac-app-store pnpm build` | `electron-builder --mac --config build/mas-demo.yml` |

`SELECTOR_STORE` is `steam` or `microsoft-store` for a build made for those stores, with the edition's ordinary configuration. `build/edition-demo.yml` exists from the first tag that supports editions; a tag without it builds the full edition only.

| | Full edition | Demo edition |
|---|---|---|
| App id (and Windows AppUserModelID) | `com.xjmusic.selector` | `com.xjmusic.selector.demo` |
| Name of the app | XJ Selector | XJ Selector Demo |
| Files | `xj-selector-<version>-<os>-<arch>.<ext>` | `xj-selector-demo-<version>-<os>-<arch>.<ext>` |
| Debian package, Linux command | `xj-selector` | `xj-selector-demo` |
| Settings and library | `XJ Selector` | `XJ Selector` (shared) |

The code and the configuration are two steps, so they can disagree. `node scripts/check-asar.mjs <path to app.asar> --edition demo` (or `full`) fails a package that holds anything but the built app, whose code and configuration are not the same edition, or that is not the edition named.

**The Mac App Store builds** are sandboxed (`build/entitlements.mas.plist`: network client, the local listener the sign-in to Spotify and YouTube answers on, files the user chooses, and bookmarks to them) and come out as one universal `.pkg`. They need the builder's own *Apple Distribution* and *3rd Party Mac Developer Installer* certificates and a provisioning profile, given at build time (`-c.mas.provisioningProfile=<file>`) and never committed. These two configurations have been checked as far as electron-builder merging and accepting them; no Mac App Store build has been made or started yet, and the sandbox has not been tried against the library folder in `<Music>`.

**Re-running.** If a run failed for a reason outside the code, use *Re-run failed jobs* on it. To run again for a tag after fixing the workflow itself, run **Release** by hand (Actions → Release → Run workflow) from `main` and type the existing tag: it checks out the tag's code, verifies it, and publishes the release if the tag has none yet (the notes of an existing release are kept). To change the code of a release, make a new tag.

**Locally.** See "Building it yourself" under "Installing". The icons in `build/` are derived from `build/brand/xj-symbol.png` by `node scripts/make-icon.mjs` (see "Branding and ownership").

**Pull requests** run `.github/workflows/ci.yml`: typecheck, tests, build, and an unpacked packaging dry run on all three systems, with the macOS one signing the app ad hoc and verifying the signature. A fourth leg builds the demo edition on Linux, starts it once to check its 10-track library, and packages it with `build/edition-demo.yml`. Its *Self-checks* job runs `pnpm smoke` on Linux with a virtual display and a dummy audio output (a PulseAudio null sink, so the checks that need a running audio clock are kept; `SELECTOR_SMOKE_NO_AUDIO` is not set there); it is marked as allowed to fail until it has been seen passing on GitHub's runners.

**Rehearsing.** To rehearse a change to the workflow, push a throwaway prerelease tag such as `v0.2.0-rc.1`, then delete that prerelease and its tag. The installers themselves (both macOS architectures, disk images, NSIS installers, AppImage, deb) were last built on GitHub's runners for v0.1.4, by the workflow this one replaced; `ci.yml` builds only the unpacked apps.

### Signing

This repository signs nothing and needs no secret. A store build is signed for its store by whoever builds it. A build made with `pnpm dist` is unsigned unless the standard electron-builder variables are set in the environment of that build:

| Variable | Effect |
|---|---|
| `CSC_LINK` | macOS: base64 of a *Developer ID Application* certificate exported as `.p12`. Enables real signing with the hardened runtime and the entitlements in `build/entitlements.mac.plist`. |
| `CSC_KEY_PASSWORD` | Password of that `.p12`. |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | macOS notarisation (all three, together with `CSC_LINK`). Without them a signed build is still not notarised and Gatekeeper still objects. |
| `WIN_CSC_LINK` | Windows: base64 of a code-signing certificate as `.pfx`/`.p12`. Signs the app and the installers. |
| `WIN_CSC_KEY_PASSWORD` | Password of that file. |

Without them: Windows shows the SmartScreen warning, macOS needs the ad-hoc overlay and the approval described under "Building it yourself", and Linux packages are not signed at all. Certificates that live on a hardware token or in a cloud HSM (now the norm for new Windows certificates) cannot be exported to a file; they need a signing service configured in `electron-builder.yml` instead and are not set up here.
