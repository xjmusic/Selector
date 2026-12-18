# Renderer memory, windows, 2026-12-18

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-18. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.2 (commit 2a36ad7), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 56 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 1 × "Reroll refused: the next record locks in within 14 beats, too soon to load another record before it."; 13 preparations
- **Cue output:** "SAMSUNG (NVIDIA High Definition Audio)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,909 samples over 900.0 s of session (largest gap between samples: 394 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 193 MB | ≤ 400 MB | met |
| 95th percentile | 272 MB | | |
| peak | 438 MB at 7:45 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 82 MB median.
Whole app (every Electron process), private bytes: median 511 MB, peak 1,906 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 193 MB | 272 MB | 438 MB |
| decode helper, while one was running or waiting (40.0% of samples) | 26 MB | 571 MB | 1,188 MB |
| whole app | 511 MB | 905 MB | 1,906 MB |

Helper isolation: **held**. 18 distinct helper pids over 7,271 samples, none of them the app window's (pid 24788).

| other processes | median | peak |
|---|---|---|
| Browser | 84 MB | 134 MB |
| Decoder helper | 26 MB | 1,188 MB |
| GPU | 141 MB | 471 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 15 MB | 15 MB |

## Steady state

Over the 16,451 samples in which nothing was being decoded or prepared: renderer 193 MB (median), of which audio on the decks 73 MB (median 1 decks; at most 146 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 119 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 319 MB |
| ledger peak (every change, since the app started) | 391 MB (within the limit) |
| loads admitted | 14 |
| loads that waited | 1 (total 4.9 s, longest 4.9 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 9 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 1, longest 4.9 s (limit 10 s).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## What the renderer held at its peak

At 7:45, 438 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 72 MB |
| Preparing (decoding, wav) | Ten Minutes WAV (WAV 16/44.1) | 0 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **245 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 193 MB |

Against the 82 MB the renderer held before the session, "everything else" is 111 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 13:23: 276 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 73 MB |
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 73 MB |
| **Audio the app holds (sum of the above)** | | **146 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 130 MB |

Against the 82 MB the renderer held before the session, "everything else" is 48 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

13 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes MP3 320 | mp3 | — | no | yes | 92 MB | 92 MB | 169 MB | 78 MB | 6.3 s | helper | 397 MB |
| 0:06 | Ten Minutes FLAC 16 | flac | — | no | no | 93 MB | 93 MB | 251 MB | 158 MB | 4.6 s | helper | 630 MB |
| 2:54 | Ten Minutes M4A | m4a | — | no | no | 179 MB | 177 MB | 259 MB | 82 MB | 4.8 s | helper | 1,186 MB |
| 3:00 | Ten Minutes FLAC 16 | flac | — | no | no | 259 MB | 182 MB | 262 MB | 80 MB | 4.7 s | helper | 621 MB |
| 3:15 | Ten Minutes M4A | m4a | — | no | no | 257 MB | 257 MB | 258 MB | 1 MB | 5.0 s | helper | 1,188 MB |
| 3:30 | Ten Minutes Vorbis | ogg | — | no | no | 257 MB | 181 MB | 275 MB | 94 MB | 5.8 s | helper | 608 MB |
| 7:21 | Ten Minutes FLAC 24 | flac | — | no | no | 188 MB | 187 MB | 270 MB | 83 MB | 3.8 s | helper | 626 MB |
| 7:30 | Ten Minutes FLAC 16 | flac | — | no | yes | 269 MB | 190 MB | 269 MB | 79 MB | 4.8 s | helper | 621 MB |
| 7:45 | Ten Minutes WAV | wav | — | no | no | 437 MB | 437 MB | 438 MB | 1 MB | 5.0 s | helper | 475 MB |
| 11:55 | Ten Minutes AIFF | aiff | — | no | yes | 193 MB | 190 MB | 195 MB | 5 MB | 4.9 s | helper | 545 MB |
| 12:00 | Ten Minutes MP3 V0 | mp3 | — | no | no | 194 MB | 193 MB | 276 MB | 82 MB | 8.2 s | helper | 550 MB |
| 12:15 | Ten Minutes M4A | m4a | — | no | no | 268 MB | 194 MB | 268 MB | 74 MB | 4.6 s | helper | 1,188 MB |
| 12:30 | Ten Minutes AIFF | aiff | — | no | no | 269 MB | 192 MB | 274 MB | 82 MB | 5.7 s | helper | 441 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 2 (1) | 82 MB | 82 MB | 274 MB | — | 441 MB | 545 MB |
| flac | 4 (3) | 83 MB | 158 MB | 270 MB | — | 621 MB | 630 MB |
| m4a | 3 (3) | 74 MB | 82 MB | 268 MB | — | 1,188 MB | 1,188 MB |
| mp3 | 2 (1) | 82 MB | 82 MB | 276 MB | — | 397 MB | 550 MB |
| ogg | 1 (1) | 94 MB | 94 MB | 275 MB | — | 608 MB | 608 MB |
| wav | 1 (1) | 1 MB | 1 MB | 438 MB | — | 475 MB | 475 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts on this platform (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves, and the highest of them. A drift of the median above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift"). The estimate is an upper bound, so the median sits below it by design; a highest factor more than 3% above it is flagged too (a decode that needed more than the gate let it start on).

| format | preparations | decoded record | helper peak (median / highest) | predicted spike | measured factor (median / highest) | estimated factor | drift (median / highest) | |
|---|---|---|---|---|---|---|---|---|
| aiff | 1 | 212 MB | 441 MB / 441 MB | 566 MB | 2.08 / 2.08 | 2.67 | -22% / -22% | **FLAGGED** |
| flac | 3 | 230 MB | 626 MB / 630 MB | 663 MB | 2.72 / 2.74 | 2.88 | -6% / -5% | within 20% |
| m4a | 3 | 230 MB | 1,188 MB / 1,188 MB | 1,231 MB | 5.16 / 5.16 | 5.34 | -3% / -3% | within 20% |
| mp3 | 1 | 230 MB | 550 MB / 550 MB | 630 MB | 2.39 / 2.39 | 2.73 | -13% / -13% | within 20% |
| ogg | 1 | 230 MB | 608 MB / 608 MB | 674 MB | 2.64 / 2.64 | 2.93 | -10% / -10% | within 20% |
| wav | 1 | 212 MB | 475 MB / 475 MB | 566 MB | 2.24 / 2.24 | 2.67 | -16% / -16% | within 20% |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 438 MB |
| 15:00 | Stop | 119 MB |

## Decode helper against the app window (golden check)

Before the session, every record of the crate was decoded (whole) and prepared (its first play, 126 BPM) once in a decode helper and once in the app window, at 48000 Hz, and the results compared by SHA-256 of their samples (the deck's with its span).

| record | format | decode: same | decoded | prepare: same | prepared | helper stages |
|---|---|---|---|---|---|---|
| Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | mp3 | yes | 8fbee2a78e25… 2 × 26,460,000 at 44100 Hz | yes | 634f3841868f… 2 × 17,582,858 at 48000 Hz | decoding → stretching |
| Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | mp3 | yes | 84763b25fa3f… 2 × 26,460,000 at 44100 Hz | yes | c61f692c2171… 2 × 17,948,571 at 48000 Hz | decoding → stretching |
| Ten Minutes M4A (M4A AAC 256, 44.1k) | m4a | yes | 6e2354a078f8… 2 × 28,800,000 at 48000 Hz | yes | 4e218129388a… 2 × 17,948,572 at 48000 Hz | decoding → stretching |
| Ten Minutes FLAC 16 (FLAC 16/44.1) | flac | yes | 3ab29a64c0bc… 2 × 28,800,000 at 48000 Hz | yes | 1ffca13ef726… 2 × 18,314,287 at 48000 Hz | decoding → stretching |
| Ten Minutes FLAC 24 (FLAC 24/48) | flac | yes | 037c579054d5… 2 × 28,800,000 at 48000 Hz | yes | 674a5539ea73… 2 × 18,314,286 at 48000 Hz | decoding → stretching |
| Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | ogg | yes | dbddc3a0429a… 2 × 28,800,000 at 48000 Hz | yes | 400917d67dca… 2 × 17,582,858 at 48000 Hz | decoding → stretching |
| Ten Minutes Opus (Ogg Opus 192, 48k) | ogg | yes | bf2b281c1882… 2 × 28,800,000 at 48000 Hz | yes | 98b31a62781d… 2 × 17,948,572 at 48000 Hz | decoding → stretching |
| Ten Minutes WAV (WAV 16/44.1) | wav | yes | 6fb3321b250a… 2 × 26,460,000 at 44100 Hz | yes | 1c416be96d1e… 2 × 18,314,287 at 48000 Hz | decoding → stretching |
| Ten Minutes AIFF (AIFF 16/44.1) | aiff | yes | 56ad8cf20466… 2 × 26,460,000 at 44100 Hz | yes | 8d8e49f18caa… 2 × 17,948,571 at 48000 Hz | decoding → stretching |

## Notes

- The page does not prefer reduced motion.
- No alert was shown during the session (no late deck, no record running out).
- Prepare's audition loaded during the set: 10.8 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 4.9 s to load "Ten Minutes M4A" while the set needed the memory."

