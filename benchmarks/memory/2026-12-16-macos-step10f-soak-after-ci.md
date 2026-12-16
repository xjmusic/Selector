# Renderer memory, macos, 2026-12-16

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-16. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 6ce9583), Electron 45.7.0, built app run hidden
- **Machine:** Apple M1 (Virtual) (3 threads), 7 GiB RAM, darwin 25.6.0
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** soak of 5 hours (300 minutes) at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 30 s: 553 accepted, refused: 2 × "Reroll refused: the next record locks in within 5 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 16 beats, too soon to load another record before it.", 30 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 1 × "Reroll refused: the next record locks in within 15 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 13 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 9 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 6 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 3 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 1 beat, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 10 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 8 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 14 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 7 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 2 beats, too soon to load another record before it."; 22 preparations caught by the 10-second samples (a preparation lasts a few seconds; most fall between two samples)
- **Cue output:** "Data Source Item 0 (Virtual)"; Prepare opened once half-way
- **Sampling:** every 10000 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private footprint, 1,800 samples over 17990.1 s of session (largest gap between samples: 10130 ms); 1 samples without the private footprint were left out.

| | measured | target (#16) | |
|---|---|---|---|
| median | 212 MB | ≤ 400 MB | met |
| 95th percentile | 284 MB | | |
| peak | 457 MB at 270:24 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Whole app (every Electron process), private footprint: median 890 MB, peak 2,463 MB.

App renderer, decode helper and whole app side by side (private footprint; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 212 MB | 284 MB | 457 MB |
| decode helper, while one was running or waiting (32.9% of samples) | 88 MB | 89 MB | 1,448 MB |
| whole app | 890 MB | 1,557 MB | 2,463 MB |

Helper isolation: **held**. 167 distinct helper pids over 593 samples, none of them the app window's (pid 12513).

| other processes | median | peak |
|---|---|---|
| Browser | 261 MB | 264 MB |
| Decoder helper | 88 MB | 1,448 MB |
| GPU | 91 MB | 108 MB |
| Utility: audio.mojom.AudioService | 43 MB | 43 MB |
| Utility: network.mojom.NetworkService | 45 MB | 45 MB |
| Utility: video_capture.mojom.VideoCaptureService | 52 MB | 52 MB |

## Steady state

Over the 1,773 samples in which nothing was being decoded or prepared: renderer 212 MB (median), of which audio on the decks 73 MB (median 1 decks; at most 146 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 137 MB.

## Audio-memory ledger

Low tier, limit 405 MB (7 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 319 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 166 |
| loads that waited | 4 (total 11.1 s, longest 4.4 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 133 |

Lock-in: 66 of 66 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 4, longest 4.4 s (limit 10 s).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## Soak

5 hours (session 18000.1 s), sampled every 10 s. Growth is the least-squares slope of the per-minute medians from the end of the 30-minute warm-up to Stop (± one standard error). Target (issue #16, #2 workstream 5): the renderer grows less than 1 MB/h and peaks at most 700 MB.

| | growth after warm-up | per-minute medians | |
|---|---|---|---|
| app renderer | 1.02 ± 1.60 MB/h | 270 | **MISSED** |
| app renderer less the audio the app holds (no deck-to-deck noise) | 1.75 ± 0.50 MB/h | 270 | reported |
| decode helper (minutes with one) | 7.85 ± 5.87 MB/h | 130 | reported |
| whole app | -24.06 ± 3.74 MB/h | 270 | reported |

| hour | renderer median | renderer peak | samples |
|---|---|---|---|
| 0–1 | 206 MB | 445 MB | 360 |
| 1–2 | 211 MB | 447 MB | 360 |
| 2–3 | 211 MB | 381 MB | 360 |
| 3–4 | 213 MB | 449 MB | 360 |
| 4–5 | 215 MB | 457 MB | 360 |

Audio discontinuities: not measured by this harness (the app plays to the output device; catching a glitch live needs a loopback capture). The offline smoke checks count them on rendered audio.

## What the renderer held at its peak

At 270:24, 457 MB (no blend playing; session playing; screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 72 MB |
| Deck (scheduled) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 73 MB |
| **Audio the app holds (sum of the above)** | | **145 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 312 MB |

The highest point during a blend, at 90:24: 447 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 67 MB |
| Deck (audible) | Ten Minutes FLAC 16 (FLAC 16/44.1) | 73 MB |
| **Audio the app holds (sum of the above)** | | **140 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 307 MB |

## Each preparation

22 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:04 | Ten Minutes Vorbis | ogg | — | no | no | — | 100 MB | 100 MB | 0 MB | 0.0 s | helper | 784 MB |
| 11:54 | Ten Minutes MP3 320 | mp3 | — | no | no | 198 MB | 198 MB | 198 MB | 0 MB | 0.0 s | helper | 308 MB |
| 16:24 | Ten Minutes MP3 V0 | mp3 | — | no | no | 200 MB | 200 MB | 201 MB | 0 MB | 0.0 s | helper | 659 MB |
| 20:54 | Ten Minutes MP3 320 | mp3 | — | no | no | 200 MB | 200 MB | 201 MB | 1 MB | 0.0 s | helper | 821 MB |
| 30:04 | Ten Minutes M4A | m4a | — | no | no | 208 MB | 207 MB | 207 MB | 0 MB | 0.0 s | helper | 1,448 MB |
| 34:34 | Ten Minutes FLAC 16 | flac | — | no | no | 204 MB | 204 MB | 204 MB | 0 MB | 0.0 s | helper | 216 MB |
| 52:44 | Ten Minutes Vorbis | ogg | — | no | no | 209 MB | 202 MB | 202 MB | 0 MB | 0.0 s | helper | 832 MB |
| 57:24 | Ten Minutes Vorbis | ogg | — | no | no | 207 MB | 207 MB | 207 MB | 0 MB | 0.0 s | helper | 768 MB |
| 116:14 | Ten Minutes M4A | m4a | — | no | no | 208 MB | 204 MB | 204 MB | 0 MB | 0.0 s | helper | 1,242 MB |
| 170:34 | Ten Minutes MP3 320 | mp3 | — | no | no | 205 MB | 205 MB | 205 MB | 0 MB | 0.0 s | helper | 261 MB |
| 179:44 | Ten Minutes MP3 V0 | mp3 | — | no | no | 211 MB | 211 MB | 212 MB | 0 MB | 0.0 s | helper | 180 MB |
| 184:14 | Ten Minutes MP3 320 | mp3 | — | no | no | 203 MB | 203 MB | 204 MB | 1 MB | 0.0 s | helper | 218 MB |
| 188:44 | Ten Minutes Vorbis | ogg | — | no | no | 213 MB | 213 MB | 213 MB | 0 MB | 0.0 s | helper | 708 MB |
| 202:14 | Ten Minutes AIFF | aiff | — | no | no | 213 MB | 213 MB | 213 MB | 0 MB | 0.0 s | helper | 89 MB |
| 220:14 | Ten Minutes AIFF | aiff | — | no | no | 211 MB | 211 MB | 211 MB | 0 MB | 0.0 s | helper | 396 MB |
| 224:44 | Ten Minutes Vorbis | ogg | — | no | no | 210 MB | 210 MB | 211 MB | 1 MB | 0.0 s | helper | 722 MB |
| 229:24 | Ten Minutes FLAC 24 | flac | — | no | no | 209 MB | 209 MB | 209 MB | 0 MB | 0.0 s | helper | 258 MB |
| 233:54 | Ten Minutes Vorbis | ogg | — | no | no | 208 MB | 208 MB | 208 MB | 0 MB | 0.0 s | helper | 545 MB |
| 238:24 | Ten Minutes Vorbis | ogg | — | no | no | 211 MB | 210 MB | 210 MB | 0 MB | 0.0 s | helper | 306 MB |
| 242:54 | Ten Minutes FLAC 24 | flac | — | no | no | 208 MB | 208 MB | 208 MB | 0 MB | 0.0 s | helper | 971 MB |
| 292:44 | Ten Minutes MP3 320 | mp3 | — | no | no | 213 MB | 213 MB | 214 MB | 1 MB | 0.0 s | helper | 170 MB |
| 297:14 | Ten Minutes FLAC 24 | flac | — | no | no | 213 MB | 213 MB | 213 MB | 0 MB | 0.0 s | helper | 927 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 2 (2) | 0 MB | 0 MB | 213 MB | — | 89 MB | 396 MB |
| flac | 4 (4) | 0 MB | 0 MB | 213 MB | — | 258 MB | 971 MB |
| m4a | 2 (2) | 0 MB | 0 MB | 207 MB | — | 1,242 MB | 1,448 MB |
| mp3 | 7 (7) | 0 MB | 1 MB | 214 MB | — | 261 MB | 821 MB |
| ogg | 7 (7) | 0 MB | 1 MB | 213 MB | — | 722 MB | 832 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts on this platform (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves, and the highest of them. A drift of the median above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift"). The estimate is an upper bound, so the median sits below it by design; a highest factor more than 3% above it is flagged too (a decode that needed more than the gate let it start on).

| format | preparations | decoded record | helper peak (median / highest) | predicted spike | measured factor (median / highest) | estimated factor | drift (median / highest) | |
|---|---|---|---|---|---|---|---|---|
| aiff | 2 | 212 MB | 89 MB / 396 MB | 516 MB | 0.42 / 1.87 | 2.44 | -83% / -23% | **FLAGGED** |
| flac | 4 | 230 MB | 258 MB / 971 MB | 1,115 MB | 1.12 / 4.22 | 4.84 | -77% / -13% | **FLAGGED** |
| m4a | 2 | 230 MB | 1,242 MB / 1,448 MB | 1,529 MB | 5.39 / 6.28 | 6.64 | -19% / -5% | within 20% |
| mp3 | 7 | 230 MB | 261 MB / 821 MB | 1,034 MB | 1.13 / 3.56 | 4.49 | -75% / -21% | **FLAGGED** |
| ogg | 7 | 230 MB | 722 MB / 832 MB | 1,024 MB | 3.13 / 3.61 | 4.44 | -29% / -19% | **FLAGGED** |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 30:00 | Prepare opened on Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) (audition on the cue output "Data Source Item 0 (Virtual)"), back to Perform after 20 s | 207 MB |
| 60:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Data Source Item 0 (Virtual)"), back to Perform after 20 s | 372 MB |
| 90:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Data Source Item 0 (Virtual)"), back to Perform after 20 s | 447 MB |
| 120:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Data Source Item 0 (Virtual)"), back to Perform after 20 s | 377 MB |
| 150:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Data Source Item 0 (Virtual)"), back to Perform after 20 s | 361 MB |
| 180:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Data Source Item 0 (Virtual)"), back to Perform after 20 s | 285 MB |
| 210:00 | Prepare opened on Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) (audition on the cue output "Data Source Item 0 (Virtual)"), back to Perform after 20 s | 353 MB |
| 240:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Data Source Item 0 (Virtual)"), back to Perform after 20 s | 286 MB |
| 270:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Data Source Item 0 (Virtual)"), back to Perform after 20 s | 430 MB |
| 300:00 | Stop | 211 MB |

## Decode helper against the app window (golden check)

Before the session, every record of the crate was decoded (whole) and prepared (its first play, 126 BPM) once in a decode helper and once in the app window, at 48000 Hz, and the results compared by SHA-256 of their samples (the deck's with its span).

| record | format | decode: same | decoded | prepare: same | prepared | helper stages |
|---|---|---|---|---|---|---|
| Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | mp3 | yes | 982d184baa1c… 2 × 28,800,000 at 48000 Hz | yes | 6d6b62d2aa3f… 2 × 17,582,858 at 48000 Hz | decoding → stretching |
| Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | mp3 | yes | 283dc74a73df… 2 × 28,800,000 at 48000 Hz | yes | 85a2a4f56198… 2 × 17,948,571 at 48000 Hz | decoding → stretching |
| Ten Minutes M4A (M4A AAC 256, 44.1k) | m4a | yes | f2e2c415b346… 2 × 28,800,000 at 48000 Hz | yes | e16830e3edaf… 2 × 17,948,572 at 48000 Hz | decoding → stretching |
| Ten Minutes FLAC 16 (FLAC 16/44.1) | flac | yes | b7ae1b7a086f… 2 × 28,800,000 at 48000 Hz | yes | 02d909369074… 2 × 18,314,287 at 48000 Hz | decoding → stretching |
| Ten Minutes FLAC 24 (FLAC 24/48) | flac | yes | 037c579054d5… 2 × 28,800,000 at 48000 Hz | yes | 674a5539ea73… 2 × 18,314,286 at 48000 Hz | decoding → stretching |
| Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | ogg | yes | 0201c96c85d6… 2 × 28,800,000 at 48000 Hz | yes | d1c1ba545b92… 2 × 17,582,858 at 48000 Hz | decoding → stretching |
| Ten Minutes Opus (Ogg Opus 192, 48k) | ogg | yes | 1b00640a1643… 2 × 28,800,000 at 48000 Hz | yes | a78e8382b6ca… 2 × 17,948,572 at 48000 Hz | decoding → stretching |
| Ten Minutes WAV (WAV 16/44.1) | wav | yes | 6fb3321b250a… 2 × 26,460,000 at 44100 Hz | yes | 0884f457572b… 2 × 16,826,251 at 44100 Hz | decoding → stretching |
| Ten Minutes AIFF (AIFF 16/44.1) | aiff | yes | 56ad8cf20466… 2 × 26,460,000 at 44100 Hz | yes | 92e187338546… 2 × 16,490,250 at 44100 Hz | decoding → stretching |

## Notes

- The page prefers reduced motion.
- No alert was shown during the session (no late deck, no record running out).
- Prepare's audition loaded during the set: 14.2 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 4. "engine: Prepare waited 4.4 s to load "Ten Minutes MP3 320" while the set needed the memory."; "engine: Prepare waited 1.0 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Prepare waited 3.8 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Prepare waited 1.9 s to load "Ten Minutes M4A" while the set needed the memory."

