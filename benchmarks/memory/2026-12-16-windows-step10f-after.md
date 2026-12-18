# Renderer memory, windows, 2026-12-16

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-16. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 4a4d150), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 55 accepted, refused: 1 × "Reroll refused: the next record locks in within 10 beats, too soon to load another record before it.", 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 1 × "Reroll refused: the next record locks in within 2 beats, too soon to load another record before it."; 13 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,949 samples over 899.7 s of session (largest gap between samples: 1803 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 194 MB | ≤ 400 MB | met |
| 95th percentile | 272 MB | | |
| peak | 445 MB at 7:36 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 86 MB median.
Whole app (every Electron process), private bytes: median 508 MB, peak 1,699 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 194 MB | 272 MB | 445 MB |
| decode helper, while one was running or waiting (37.7% of samples) | 25 MB | 332 MB | 1,188 MB |
| whole app | 508 MB | 749 MB | 1,699 MB |

Helper isolation: **held**. 18 distinct helper pids over 6,869 samples, none of them the app window's (pid 50352).

| other processes | median | peak |
|---|---|---|
| Browser | 84 MB | 119 MB |
| Decoder helper | 25 MB | 1,188 MB |
| GPU | 182 MB | 554 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 15 MB | 15 MB |

## Steady state

Over the 17,392 samples in which nothing was being decoded or prepared: renderer 194 MB (median), of which audio on the decks 72 MB (median 1 decks; at most 145 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 120 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 319 MB |
| ledger peak (every change, since the app started) | 390 MB (within the limit) |
| loads admitted | 14 |
| loads that waited | 1 (total 2.0 s, longest 2.0 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 13 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 1, longest 2.0 s (limit 10 s).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## What the renderer held at its peak

At 7:36, 445 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 72 MB |
| Deck (scheduled) | Ten Minutes FLAC 16 (FLAC 16/44.1) | 73 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **318 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 127 MB |

Against the 86 MB the renderer held before the session, "everything else" is 42 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 8:43: 274 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 72 MB |
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 72 MB |
| **Audio the app holds (sum of the above)** | | **144 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 131 MB |

Against the 86 MB the renderer held before the session, "everything else" is 45 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

13 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes WAV | wav | — | no | yes | 95 MB | 95 MB | 167 MB | 72 MB | 0.7 s | helper | 256 MB |
| 0:01 | Ten Minutes MP3 V0 | mp3 | — | no | no | 96 MB | 96 MB | 251 MB | 155 MB | 2.4 s | helper | 592 MB |
| 2:48 | Ten Minutes MP3 320 | mp3 | — | no | no | 172 MB | 171 MB | 254 MB | 83 MB | 2.6 s | helper | 593 MB |
| 3:00 | Ten Minutes M4A | m4a | — | no | no | 250 MB | 172 MB | 249 MB | 77 MB | 2.1 s | helper | 1,188 MB |
| 3:15 | Ten Minutes Opus | ogg | — | no | no | 251 MB | 251 MB | 252 MB | 0 MB | 2.2 s | helper | 567 MB |
| 7:15 | Ten Minutes MP3 320 | mp3 | — | no | yes | 191 MB | 186 MB | 188 MB | 2 MB | 0.1 s | helper | 608 MB |
| 7:15 | Ten Minutes M4A | m4a | — | no | no | 186 MB | 186 MB | 268 MB | 82 MB | 2.2 s | helper | 1,186 MB |
| 7:30 | Ten Minutes FLAC 16 | flac | — | no | yes | 270 MB | 196 MB | 274 MB | 79 MB | 1.9 s | helper | 619 MB |
| 7:45 | Ten Minutes Vorbis | ogg | — | no | no | 433 MB | 357 MB | 434 MB | 77 MB | 2.4 s | helper | 607 MB |
| 11:42 | Ten Minutes FLAC 24 | flac | — | no | no | 191 MB | 190 MB | 273 MB | 83 MB | 1.7 s | helper | 627 MB |
| 11:45 | Ten Minutes MP3 V0 | mp3 | — | no | no | 274 MB | 194 MB | 276 MB | 82 MB | 2.2 s | helper | 587 MB |
| 12:00 | Ten Minutes FLAC 24 | flac | — | no | no | 274 MB | 193 MB | 273 MB | 79 MB | 1.6 s | helper | 601 MB |
| 12:15 | Ten Minutes MP3 V0 | mp3 | — | no | no | 271 MB | 190 MB | 273 MB | 83 MB | 2.2 s | helper | 586 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| flac | 3 (2) | 79 MB | 83 MB | 274 MB | — | 619 MB | 627 MB |
| m4a | 2 (2) | 77 MB | 82 MB | 268 MB | — | 1,186 MB | 1,188 MB |
| mp3 | 5 (4) | 83 MB | 155 MB | 276 MB | — | 592 MB | 608 MB |
| ogg | 2 (2) | 0 MB | 77 MB | 434 MB | — | 567 MB | 607 MB |
| wav | 1 (0) | — | — | 167 MB | — | 256 MB | 256 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts on this platform (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves, and the highest of them. A drift of the median above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift"). The estimate is an upper bound, so the median sits below it by design; a highest factor more than 3% above it is flagged too (a decode that needed more than the gate let it start on).

| format | preparations | decoded record | helper peak (median / highest) | predicted spike | measured factor (median / highest) | estimated factor | drift (median / highest) | |
|---|---|---|---|---|---|---|---|---|
| flac | 2 | 230 MB | 601 MB / 627 MB | 666 MB | 2.61 / 2.72 | 2.89 | -10% / -6% | within 20% |
| m4a | 2 | 230 MB | 1,186 MB / 1,188 MB | 1,231 MB | 5.15 / 5.16 | 5.34 | -4% / -3% | within 20% |
| mp3 | 4 | 230 MB | 587 MB / 593 MB | 630 MB | 2.55 / 2.57 | 2.73 | -7% / -6% | within 20% |
| ogg | 2 | 230 MB | 567 MB / 607 MB | 674 MB | 2.46 / 2.63 | 2.93 | -16% / -10% | within 20% |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 445 MB |
| 15:00 | Stop | 192 MB |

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

- No alert was shown during the session (no late deck, no record running out).
- Prepare's audition loaded during the set: 4.9 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 2.0 s to load "Ten Minutes MP3 320" while the set needed the memory."

