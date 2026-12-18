# Renderer memory, windows, 2026-12-18

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-18. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.2 (commit d7ea636), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 56 accepted, refused: 4 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 14 preparations
- **Cue output:** "SAMSUNG (NVIDIA High Definition Audio)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,946 samples over 899.8 s of session (largest gap between samples: 193 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 197 MB | ≤ 400 MB | met |
| 95th percentile | 274 MB | | |
| peak | 441 MB at 7:42 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 85 MB median.
Whole app (every Electron process), private bytes: median 492 MB, peak 1,782 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 197 MB | 274 MB | 441 MB |
| decode helper, while one was running or waiting (39.9% of samples) | 25 MB | 490 MB | 1,188 MB |
| whole app | 492 MB | 777 MB | 1,782 MB |

Helper isolation: **held**. 19 distinct helper pids over 7,270 samples, none of them the app window's (pid 38644).

| other processes | median | peak |
|---|---|---|
| Browser | 87 MB | 136 MB |
| Decoder helper | 25 MB | 1,188 MB |
| GPU | 155 MB | 420 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 17,052 samples in which nothing was being decoded or prepared: renderer 198 MB (median), of which audio on the decks 72 MB (median 1 decks; at most 144 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 123 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 318 MB |
| ledger peak (every change, since the app started) | 389 MB (within the limit) |
| loads admitted | 15 |
| loads that waited | 1 (total 3.7 s, longest 3.7 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 12 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 1, longest 3.7 s (limit 10 s).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## What the renderer held at its peak

At 7:42, 441 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 72 MB |
| Deck (scheduled) | Ten Minutes Opus (Ogg Opus 192, 48k) | 72 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **317 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 124 MB |

Against the 85 MB the renderer held before the session, "everything else" is 38 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 13:13: 278 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 72 MB |
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 72 MB |
| **Audio the app holds (sum of the above)** | | **144 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 134 MB |

Against the 85 MB the renderer held before the session, "everything else" is 48 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

14 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes MP3 V0 | mp3 | — | no | yes | 93 MB | 93 MB | 174 MB | 81 MB | 4.0 s | helper | 586 MB |
| 0:04 | Ten Minutes Vorbis | ogg | — | no | no | 96 MB | 96 MB | 257 MB | 161 MB | 4.3 s | helper | 609 MB |
| 2:44 | Ten Minutes Opus | ogg | — | no | yes | 176 MB | 176 MB | 177 MB | 1 MB | 0.3 s | helper | 317 MB |
| 2:45 | Ten Minutes WAV | wav | — | no | no | 176 MB | 176 MB | 257 MB | 81 MB | 1.2 s | helper | 387 MB |
| 3:00 | Ten Minutes FLAC 24 | flac | — | no | no | 260 MB | 186 MB | 269 MB | 83 MB | 2.3 s | helper | 610 MB |
| 3:15 | Ten Minutes MP3 320 | mp3 | — | no | no | 265 MB | 182 MB | 257 MB | 75 MB | 4.1 s | helper | 595 MB |
| 7:11 | Ten Minutes Opus | ogg | — | no | no | 189 MB | 189 MB | 270 MB | 81 MB | 3.6 s | helper | 571 MB |
| 7:15 | Ten Minutes WAV | wav | — | no | no | 270 MB | 270 MB | 270 MB | 0 MB | 1.1 s | helper | 387 MB |
| 7:30 | Ten Minutes Opus | ogg | — | no | yes | 268 MB | 197 MB | 273 MB | 76 MB | 3.5 s | helper | 567 MB |
| 7:45 | Ten Minutes Vorbis | ogg | — | no | no | 436 MB | 362 MB | 438 MB | 77 MB | 4.1 s | helper | 610 MB |
| 11:37 | Ten Minutes M4A | m4a | — | no | no | 196 MB | 195 MB | 271 MB | 76 MB | 4.0 s | helper | 1,185 MB |
| 11:46 | Ten Minutes WAV | wav | — | no | no | 268 MB | 193 MB | 269 MB | 77 MB | 1.4 s | helper | 391 MB |
| 12:00 | Ten Minutes M4A | m4a | — | no | no | 269 MB | 195 MB | 274 MB | 80 MB | 3.6 s | helper | 1,188 MB |
| 12:15 | Ten Minutes FLAC 24 | flac | — | no | no | 273 MB | 194 MB | 275 MB | 81 MB | 2.5 s | helper | 612 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| flac | 2 (2) | 81 MB | 83 MB | 275 MB | — | 610 MB | 612 MB |
| m4a | 2 (2) | 76 MB | 80 MB | 274 MB | — | 1,185 MB | 1,188 MB |
| mp3 | 2 (1) | 75 MB | 75 MB | 257 MB | — | 586 MB | 595 MB |
| ogg | 5 (3) | 81 MB | 161 MB | 438 MB | — | 571 MB | 610 MB |
| wav | 3 (3) | 77 MB | 81 MB | 270 MB | — | 387 MB | 391 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts on this platform (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves, and the highest of them. A drift of the median above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift"). The estimate is an upper bound, so the median sits below it by design; a highest factor more than 3% above it is flagged too (a decode that needed more than the gate let it start on).

| format | preparations | decoded record | helper peak (median / highest) | predicted spike | measured factor (median / highest) | estimated factor | drift (median / highest) | |
|---|---|---|---|---|---|---|---|---|
| flac | 2 | 230 MB | 610 MB / 612 MB | 666 MB | 2.65 / 2.66 | 2.89 | -8% / -8% | within 20% |
| m4a | 2 | 230 MB | 1,185 MB / 1,188 MB | 1,231 MB | 5.14 / 5.16 | 5.34 | -4% / -3% | within 20% |
| mp3 | 1 | 230 MB | 595 MB / 595 MB | 634 MB | 2.58 / 2.58 | 2.75 | -6% / -6% | within 20% |
| ogg | 3 | 230 MB | 609 MB / 610 MB | 674 MB | 2.64 / 2.65 | 2.93 | -10% / -9% | within 20% |
| wav | 3 | 212 MB | 387 MB / 391 MB | 416 MB | 1.83 / 1.84 | 1.96 | -7% / -6% | within 20% |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 441 MB |
| 15:00 | Stop | 160 MB |

## Decode helper against the app window (golden check)

Before the session, every record of the crate was decoded (whole) and prepared (its first play, 126 BPM) once in a decode helper and once in the app window, at 48000 Hz, and the results compared by SHA-256 of their samples (the deck's with its span).

| record | format | decode: same | decoded | prepare: same | prepared | helper stages |
|---|---|---|---|---|---|---|
| Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | mp3 | yes | 5a5b92478ab8… 2 × 28,800,000 at 48000 Hz | yes | 17d47463bc6e… 2 × 17,582,858 at 48000 Hz | decoding → stretching |
| Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | mp3 | yes | 56ac8bde6529… 2 × 28,800,000 at 48000 Hz | yes | 76178ccd555d… 2 × 17,948,571 at 48000 Hz | decoding → stretching |
| Ten Minutes M4A (M4A AAC 256, 44.1k) | m4a | yes | 6e2354a078f8… 2 × 28,800,000 at 48000 Hz | yes | 4e218129388a… 2 × 17,948,572 at 48000 Hz | decoding → stretching |
| Ten Minutes FLAC 16 (FLAC 16/44.1) | flac | yes | 3ab29a64c0bc… 2 × 28,800,000 at 48000 Hz | yes | 1ffca13ef726… 2 × 18,314,287 at 48000 Hz | decoding → stretching |
| Ten Minutes FLAC 24 (FLAC 24/48) | flac | yes | 037c579054d5… 2 × 28,800,000 at 48000 Hz | yes | 674a5539ea73… 2 × 18,314,286 at 48000 Hz | decoding → stretching |
| Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | ogg | yes | dbddc3a0429a… 2 × 28,800,000 at 48000 Hz | yes | 400917d67dca… 2 × 17,582,858 at 48000 Hz | decoding → stretching |
| Ten Minutes Opus (Ogg Opus 192, 48k) | ogg | yes | bf2b281c1882… 2 × 28,800,000 at 48000 Hz | yes | 98b31a62781d… 2 × 17,948,572 at 48000 Hz | decoding → stretching |
| Ten Minutes WAV (WAV 16/44.1) | wav | yes | 6fb3321b250a… 2 × 26,460,000 at 44100 Hz | yes | 0884f457572b… 2 × 16,826,251 at 44100 Hz | decoding → stretching |
| Ten Minutes AIFF (AIFF 16/44.1) | aiff | yes | 56ad8cf20466… 2 × 26,460,000 at 44100 Hz | yes | 92e187338546… 2 × 16,490,250 at 44100 Hz | decoding → stretching |

## Notes

- The page does not prefer reduced motion.
- No alert was shown during the session (no late deck, no record running out).
- Prepare's audition loaded during the set: 8.3 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 3.7 s to load "Ten Minutes M4A" while the set needed the memory."

