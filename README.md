# Selector

Next-gen Record Party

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

## Development

Prerequisites: Node 22, pnpm 9 or newer. Dependencies are Electron, React, zustand, Vite (through electron-vite), vitest and TypeScript; there are no native modules.

| Command | What it does |
|---|---|
| `pnpm install` | Installs dependencies (downloads the Electron binary). |
| `pnpm dev` | Runs the app from source with hot reload (electron-vite dev server). |
| `pnpm test` | Runs the unit tests (vitest; pure logic in `src/core`, `src/dsp`, `src/main`, and the renderer's models). |
| `pnpm typecheck` | Type-checks the main/preload code and the renderer code against their own tsconfigs. |
| `pnpm build` | Builds main, preload and renderer into `out/`. |
| `pnpm smoke` | Builds, launches the built app headless on a temporary library and runs the renderer's self-checks (bridge, library, DSP worker, audio worklet, an offline-rendered mix that is measured, a live session, the Perform and Prepare screens). Exits non-zero on any failed check or renderer console error. |
| `pnpm dist` | Builds and packages installers for the current platform with electron-builder (`pnpm dist:dir` for an unpacked app only). |

Two environment variables exist for tests and tooling: `SELECTOR_USER_DATA=<dir>` puts settings, secrets and the default library in that folder instead of the real ones, and `SELECTOR_SMOKE=1` runs the self-checks and exits.

## Using Selector

The quickest way to hear it: on first launch the Library is empty and offers **Add demo records** (so do the Prepare and Perform screens). That creates a "Demo Crate" playlist of six synthesized records, already prepared. Open **Perform**, press **Start**, and it mixes by itself.

With your own music the journey is:

1. **Connections** — connect Spotify and/or YouTube, and Beatport (see below).
2. **Connections → playlists** — tick the playlists to sync. Every track becomes a *wanted* record in the Library, linked to its playlist. You can also create local playlists and import audio files you already own (button, or drop files on the Library window).
3. **Library** — for each wanted record choose *Find on Beatport* (or attach a file yourself). A record with audio is *acquired*.
4. **Prepare** — the record is analysed in the background and a beat grid is suggested. Check the grid against the waveform and the metronome click, set the meter, label Drops (`D`) and Breaks (`B`) on the playhead, mark the Prime Drop (`P`), and press **Confirm prepared** (`Ctrl/Cmd+Enter`). The verdict panel says what is still missing. Editing a confirmed record withdraws the confirmation until you confirm again.
5. **Perform** — pick a playlist and a target tempo and press Start. The timeline scrolls right to left; the next record, why it was chosen, and every fade of the coming transition are shown. Until the next record is locked in you can **Reroll**, pick another record by hand, or switch to another playlist; fade handles on the timeline can be dragged at any time before they play. Each deck has EQ knobs, kill switches, filter, echo, fader, pitch dip/push, brake, echo out, loop rolls and a scratch strip; momentary effects slip back into place when released. `?` lists the keyboard shortcuts.

### Spotify and YouTube developer apps

Selector does not ship with API credentials: you register your own developer app once and paste its client id into the Connections screen. The redirect URIs are fixed and must be registered exactly as written (the Connections screen shows them with a copy button):

| Service | Where | Redirect URI to register | What to paste into Selector |
|---|---|---|---|
| Spotify | developer.spotify.com → Dashboard → Create app (Web API) | `http://127.0.0.1:43821/callback` | Client ID (no secret; PKCE is used) |
| YouTube | console.cloud.google.com → enable "YouTube Data API v3" → OAuth consent screen → Credentials → OAuth client ID | `http://127.0.0.1:43822/callback` | Client ID and, if Google issued one, the client secret |

Sign-in opens your browser; the app listens on that loopback port only while a sign-in is in progress. Scopes requested: Spotify `playlist-read-private playlist-read-collaborative`, YouTube `youtube.readonly`. A Spotify app in development mode can only read playlists you own or collaborate on, for accounts on the app's user list. Tokens are stored encrypted with the operating system's keychain (the Connections screen warns when that is unavailable).

### Beatport

Beatport has no public purchase API, so acquisition is an assisted flow. *Find on Beatport* opens a Beatport window inside the app on a search for the record. You sign in, choose the right version, **buy it and start the download yourself**; Selector never clicks, types or submits anything on the page. The next file downloaded in that window is captured, copied into the library and attached to the record. If the download cannot be attached automatically (for example a zip archive), it is kept in `<library>/downloads` and the Library shows a banner to attach it by hand.

## Architecture

```
src/shared/     types.ts (domain model), ipc.ts (the bridge contract), grid.ts — no runtime dependencies
src/core/       pure domain logic: structure validation and insights, harmony, low-pattern similarity,
                selection, transition planning, SessionPlanner (owns the plan and the decision log)
src/dsp/        pure DSP: decode (WAV/AIFF), tempo and grid detection, key, loudness, band calibration,
                LR4 3-band split, pitch-preserving time-stretch, waveform, demo-track synth
src/main/       Electron main process: library store (atomic JSON + audio files on disk), settings,
                secrets, IPC handlers, the selector-media:// protocol, providers (Spotify, YouTube, Beatport)
src/preload/    exposes window.selector (the SelectorApi of src/shared/ipc.ts)
src/renderer/src/
  audio/        DSP Web Worker client, decode, background analysis service, demo records
  engine/       MixEngine: AudioContext clock, deck AudioWorklet, isolator/effects graph, automation
  session/      SessionController: drives MixEngine from SessionPlanner in real time; the session store
  prepare/      Prepare screen (waveform workbench, grid, meter, labels, verdict)
  perform/      Perform screen (timeline, decision panel, deck strips, log)
  screens/      Library, Connections, Settings
  state/, components/, styles/   stores, shared widgets, design tokens
scripts/smoke.mjs   launches the built app headless and collects the self-check result
```

**Playback model.** Every record is pre-rendered offline, in a Web Worker, to the session's target tempo with a pitch-preserving time-stretch, so one record beat equals one master beat. Decks are AudioWorklet players pinned sample-accurately to one AudioContext clock: a record's Preprime Break is placed on the previous record's Postprime Break, its Prime Drop plays alone, and the per-band gains of both decks follow the planned transition. Live effects (pitch dip, scratch, brake, loop roll) are rate and position manipulations with *slip*: on release the deck is exactly where it would have been, so the automatic mix stays aligned whatever the human does. The plan (plays, transitions, selection decisions, log) is owned by `SessionPlanner` in `src/core`; the renderer's `SessionController` prepares decks ahead of time, applies the plan to the engine, and reports the playhead back.

| README | Where it is implemented |
|---|---|
| 1 desktop app, one codebase | Electron + electron-vite; `src/main`, `src/preload`, `src/renderer`; `pnpm dist` (electron-builder) |
| 2 library on local disk | `src/main/store/LibraryStore.ts` (+ `atomicFile.ts`, `audioFiles.ts`), `src/main/media.ts` |
| 3 plays audio locally | `src/renderer/src/engine` (MixEngine, `deck.worklet.ts`, `graph.ts`) |
| 4 Spotify / YouTube accounts | `src/main/providers/oauth/*`, `spotify.ts`, `youtube.ts`, `connections.ts`; `screens/connections` |
| 5 Beatport account | `src/main/providers/beatport.ts`, `beatport/rules.ts` |
| 6 choose playlists to sync | `src/main/providers/sync.ts`; `screens/connections/RemotePlaylists.tsx` |
| 7a–7b records from playlists | `sync.ts` → `LibraryStore` (records with sources and playlist links) |
| 7c acquire from Beatport | `beatport.ts`, `beatport/capture.ts`; Library record menu and the kept-downloads banner |
| 7d, 8a–8d preparation | `src/renderer/src/prepare/*`; validation in `src/core/structure.ts` |
| 8e structure insights | `src/core/structure.ts`, `src/core/insights.ts`; Prepare verdict panel, Perform deck strips |
| 9a target tempo, time-stretch | `src/dsp/stretch.ts`, `engine/prepare.ts`, `audio/dsp.worker.ts` |
| 9b–9d selection | `src/core/selection.ts`, `harmony.ts`, `similarity.ts`; analysis precached by `audio/analysisService.ts` with `src/dsp/analyze.ts` |
| 9e–9f Prime Drop solo, break on break | `src/core/timeline.ts`, `transition.ts`, `session.ts`; executed by `engine/automation.ts` and the deck worklet |
| 9g 3-band isolator | `src/dsp/bands.ts` (per-record crossovers), `src/dsp/filters.ts`, `engine/graph.ts` |
| 9i transition choreography | `src/core/transition.ts` (per-band moves, low swap on the most similar bar) |
| 10 the performance surface | `src/renderer/src/perform/*`, `session/controller.ts`, `session/store.ts` |
| 11 switch playlist mid-session | `SessionPlanner.switchPlaylist`, `SessionController.switchPlaylist`; Perform decision panel |

(The README has no 9h.)

## Status of v0.1.0

**Verified by automated checks** (`pnpm typecheck`, `pnpm test`, `pnpm smoke`):

- Unit tests of the domain logic, DSP, library store, provider clients (against recorded/fake HTTP), and the session controller (against a fake engine, including 50 consecutive transitions).
- In the real built app, headless: library and settings round trips through the bridge; the DSP worker and deck worklet load from the production `file://` build under the Content-Security-Policy; an offline render of a two-record mix through the real engine, measured: beat alignment within 3 ms, no simultaneous low band, the Prime Drop solo; a live session on a real AudioContext with reroll, override, playlist switch and a move edit; the Perform and Prepare screens against a running session.

**Verified by hand-driven runs of the built app** (scripted real mouse and keyboard input, screenshots; Windows 11): first launch → demo records → Library → Prepare (un-confirm, re-confirm) → a nine-minute session of twelve records with reroll, manual override, a dragged fade handle, reset to auto, kills, filter, pitch dip/push, brake, scratch, loop roll, echo out, a playlist switch into records imported from WAV files on disk and prepared by keyboard, navigation to other screens and a window resize while playing, and stop. The renderer console stayed empty, memory did not grow over the session, and CPU use returned to near zero after stopping.

**Not verified:**

- **Nobody has listened to it.** Every statement about the sound comes from measurements of rendered audio and from the engine's state, not from ears.
- **Live services.** Spotify, YouTube and Beatport were never contacted: the OAuth flow, playlist listing and sync are tested against fakes built from the providers' documentation, and the Beatport flow (sign-in detection, download capture) is tested with a fake download. Expect to find differences on first contact.
- **Packaging.** `pnpm dist:dir` was run on Windows 11 only: the unpacked `Selector.exe` it produces passes the same self-checks as `pnpm smoke`. Installers, macOS and Linux builds, application icons and code signing are untested, and electron-builder runs on its defaults (no configuration, so the package also contains the sources).
- **Real records.** Only synthesized audio (up to about two minutes, WAV) was played. Long files, MP3/FLAC/M4A decoding (left to Chromium), tempo detection on real music and memory use with six-minute records are unmeasured.

**Known limitations:**

- A record must have one constant tempo; there is no support for tempo changes or drifting grids.
- An existing record cannot be added to a second local playlist (synced playlists share records automatically).
- The target tempo is fixed for a session; changing it takes effect at the next start.
- Fades are linear and the low bands are never overlapped, so the level dips briefly around the low swap of a transition.
- Loop roll repeats the beats that follow the moment it is engaged. Scratching has no spin-on after release. Records with more than two channels play their first two.
- Background analysis pauses while a session is preparing or playing (opening a record in Prepare still analyses it).
- If the next record cannot be made ready in time the current one keeps playing and the transition is compressed or the record skipped; if nothing can replace it there can be silence after the current record ends. Both are reported in the log.
- A Beatport download that was kept but not attached is only remembered until the app restarts (the file stays in `<library>/downloads`).
- Libraries written by pre-release builds are not migrated.
