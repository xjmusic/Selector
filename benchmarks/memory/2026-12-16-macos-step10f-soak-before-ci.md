# Renderer memory, macos, 2026-12-16

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-16. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 44e7721), Electron 45.7.0, built app run hidden
- **Machine:** Apple M1 (Virtual) (3 threads), 7 GiB RAM, darwin 25.6.0
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** soak of 2 hours (120 minutes) at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 30 s: 222 accepted, refused: 1 × "Reroll refused: the next record locks in within 11 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 5 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 1 beat, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 17 beats, too soon to load another record before it.", 7 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 1 × "Reroll refused: the next record locks in within 2 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 12 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 9 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 13 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 16 beats, too soon to load another record before it."; 11 preparations caught by the 10-second samples (a preparation lasts a few seconds; most fall between two samples)
- **Cue output:** "Data Source Item 0 (Virtual)"; Prepare opened once half-way
- **Sampling:** every 10000 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private footprint, 720 samples over 7190.0 s of session (largest gap between samples: 10036 ms); 1 samples without the private footprint were left out.

| | measured | target (#16) | |
|---|---|---|---|
| median | 215 MB | ≤ 400 MB | met |
| 95th percentile | 292 MB | | |
| peak | 446 MB at 30:24 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Whole app (every Electron process), private footprint: median 1,319 MB, peak 2,626 MB.

App renderer, decode helper and whole app side by side (private footprint; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 215 MB | 292 MB | 446 MB |
| decode helper, while one was running or waiting (31.5% of samples) | 89 MB | 112 MB | 1,434 MB |
| whole app | 1,319 MB | 1,803 MB | 2,626 MB |

Helper isolation: **held**. 64 distinct helper pids over 228 samples, none of them the app window's (pid 8967).

| other processes | median | peak |
|---|---|---|
| Browser | 357 MB | 368 MB |
| Decoder helper | 89 MB | 1,434 MB |
| GPU | 104 MB | 129 MB |
| Utility: audio.mojom.AudioService | 60 MB | 60 MB |
| Utility: network.mojom.NetworkService | 61 MB | 61 MB |
| Utility: tracing.mojom.TracingService | 190 MB | 203 MB |
| Utility: video_capture.mojom.VideoCaptureService | 68 MB | 69 MB |

## Steady state

Over the 708 samples in which nothing was being decoded or prepared: renderer 215 MB (median), of which audio on the decks 73 MB (median 1 decks; at most 146 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 141 MB.

## Audio-memory ledger

Low tier, limit 405 MB (7 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 312 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 63 |
| loads that waited | 1 (total 3.8 s, longest 3.8 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 51 |

Lock-in: 26 of 26 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 1, longest 3.8 s (limit 10 s).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## Soak

2 hours (session 7201.5 s), sampled every 10 s. Growth is the least-squares slope of the per-minute medians from the end of the 30-minute warm-up to Stop (± one standard error). Target (issue #16, #2 workstream 5): the renderer grows less than 1 MB/h and peaks at most 700 MB.

| | growth after warm-up | per-minute medians | |
|---|---|---|---|
| app renderer | 8.96 ± 8.64 MB/h | 90 | **MISSED** |
| app renderer less the audio the app holds (no deck-to-deck noise) | 9.48 ± 0.53 MB/h | 90 | reported |
| decode helper (minutes with one) | -0.05 ± 4.69 MB/h | 43 | reported |
| whole app | 11.59 ± 22.17 MB/h | 90 | reported |

| hour | renderer median | renderer peak | samples |
|---|---|---|---|
| 0–1 | 209 MB | 446 MB | 360 |
| 1–2 | 218 MB | 377 MB | 360 |

Audio discontinuities: not measured by this harness (the app plays to the output device; catching a glitch live needs a loopback capture). The offline smoke checks count them on rendered audio.

## What the renderer held at its peak

At 30:24, 446 MB (no blend playing; session playing; screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 72 MB |
| Deck (scheduled) | Ten Minutes AIFF (AIFF 16/44.1) | 67 MB |
| **Audio the app holds (sum of the above)** | | **139 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 307 MB |

The highest point during a blend, at 117:34: 296 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 72 MB |
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 72 MB |
| **Audio the app holds (sum of the above)** | | **144 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 152 MB |

## Each preparation

11 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 11:44 | Ten Minutes AIFF | aiff | — | no | no | 193 MB | 193 MB | 194 MB | 1 MB | 0.0 s | helper | 392 MB |
| 16:24 | Ten Minutes M4A | m4a | — | no | no | 198 MB | 194 MB | 194 MB | 0 MB | 0.0 s | helper | 798 MB |
| 20:54 | Ten Minutes FLAC 24 | flac | — | no | no | 197 MB | 197 MB | 197 MB | 0 MB | 0.0 s | helper | 407 MB |
| 30:04 | Ten Minutes AIFF | aiff | — | no | no | 197 MB | 196 MB | 196 MB | 0 MB | 0.0 s | helper | 391 MB |
| 44:04 | Ten Minutes MP3 320 | mp3 | — | no | no | 286 MB | 285 MB | 285 MB | 0 MB | 0.0 s | helper | 836 MB |
| 52:34 | Ten Minutes MP3 V0 | mp3 | — | no | no | 209 MB | 209 MB | 210 MB | 0 MB | 0.0 s | helper | 103 MB |
| 61:54 | Ten Minutes Vorbis | ogg | — | no | no | 208 MB | 208 MB | 208 MB | 0 MB | 0.0 s | helper | 974 MB |
| 79:54 | Ten Minutes Opus | ogg | — | no | no | 214 MB | 214 MB | 214 MB | 0 MB | 0.0 s | helper | 159 MB |
| 84:24 | Ten Minutes FLAC 16 | flac | — | no | no | 214 MB | 212 MB | 212 MB | 0 MB | 0.0 s | helper | 495 MB |
| 89:04 | Ten Minutes Opus | ogg | — | no | no | 209 MB | 209 MB | 209 MB | 0 MB | 0.0 s | helper | 795 MB |
| 102:44 | Ten Minutes M4A | m4a | — | no | no | 217 MB | 217 MB | 218 MB | 1 MB | 0.0 s | helper | 1,434 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 2 (2) | 0 MB | 1 MB | 196 MB | — | 391 MB | 392 MB |
| flac | 2 (2) | 0 MB | 0 MB | 212 MB | — | 407 MB | 495 MB |
| m4a | 2 (2) | 0 MB | 1 MB | 218 MB | — | 798 MB | 1,434 MB |
| mp3 | 2 (2) | 0 MB | 0 MB | 285 MB | — | 103 MB | 836 MB |
| ogg | 3 (3) | 0 MB | 0 MB | 214 MB | — | 795 MB | 974 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves. A drift above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift").

| format | preparations | decoded record | helper peak | predicted spike | measured factor | estimated factor | drift | |
|---|---|---|---|---|---|---|---|---|
| aiff | 2 | 212 MB | 391 MB | 516 MB | 1.85 | 2.44 | -24% | **FLAGGED** |
| flac | 2 | 230 MB | 407 MB | 713 MB | 1.77 | 3.09 | -43% | **FLAGGED** |
| m4a | 2 | 230 MB | 798 MB | 1,279 MB | 3.46 | 5.55 | -38% | **FLAGGED** |
| mp3 | 2 | 230 MB | 103 MB | 680 MB | 0.45 | 2.95 | -85% | **FLAGGED** |
| ogg | 3 | 230 MB | 795 MB | 678 MB | 3.45 | 2.94 | +17% | within 20% |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 30:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Data Source Item 0 (Virtual)"), back to Perform after 20 s | 381 MB |
| 60:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Data Source Item 0 (Virtual)"), back to Perform after 20 s | 207 MB |
| 90:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Data Source Item 0 (Virtual)"), back to Perform after 20 s | 285 MB |
| 120:01 | Stop | 221 MB |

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

- No alert was shown during the session (no late deck, no record running out).
- Prepare's audition loaded during the set: 4.8 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 1 (1 waits, longest 3.8 s). "engine: Loading "Ten Minutes AIFF" waited 3.8 s for another record to finish loading."

