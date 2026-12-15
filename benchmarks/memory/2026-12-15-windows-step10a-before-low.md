# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit df14afd), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 14 preparations
- **Memory tier:** forced to low (SELECTOR_MEMORY_TIER)
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,988 samples over 900.2 s of session (largest gap between samples: 193 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 209 MB | ≤ 400 MB | met |
| 95th percentile | 290 MB | | |
| peak | 459 MB at 7:40 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 88 MB median.
Whole app (every Electron process), private bytes: median 646 MB, peak 1,996 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 209 MB | 290 MB | 459 MB |
| decode helper, while one was running or waiting (39.5% of samples) | 24 MB | 485 MB | 1,185 MB |
| whole app | 646 MB | 959 MB | 1,996 MB |

Helper isolation: **held**. 21 distinct helper pids over 7,308 samples, none of them the app window's (pid 39376).

| other processes | median | peak |
|---|---|---|
| Browser | 84 MB | 124 MB |
| Decoder helper | 24 MB | 1,185 MB |
| GPU | 278 MB | 809 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 17,255 samples in which nothing was being decoded or prepared: renderer 209 MB (median), of which audio on the decks 73 MB (median 1 decks; at most 146 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 136 MB.

## Audio-memory ledger

Low tier (forced with SELECTOR_MEMORY_TIER), limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 318 MB |
| ledger peak (every change, since the app started) | 390 MB (within the limit) |
| loads admitted | 15 |
| loads that waited | 1 (total 3.3 s, longest 3.3 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 13 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 7:40, 459 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 72 MB |
| Deck (scheduled) | Ten Minutes Opus (Ogg Opus 192, 48k) | 72 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **317 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 142 MB |

Against the 88 MB the renderer held before the session, "everything else" is 54 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 13:11: 296 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 73 MB |
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 72 MB |
| **Audio the app holds (sum of the above)** | | **145 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 151 MB |

Against the 88 MB the renderer held before the session, "everything else" is 63 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

14 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes M4A | m4a | — | no | yes | 96 MB | 96 MB | 173 MB | 78 MB | 2.0 s | helper | 1,185 MB |
| 0:02 | Ten Minutes Vorbis | ogg | — | no | no | 100 MB | 100 MB | 261 MB | 161 MB | 2.6 s | helper | 610 MB |
| 2:42 | Ten Minutes WAV | wav | — | no | no | 191 MB | 191 MB | 265 MB | 74 MB | 0.9 s | helper | 390 MB |
| 2:45 | Ten Minutes Vorbis | ogg | — | no | no | 265 MB | 188 MB | 270 MB | 82 MB | 2.4 s | helper | 611 MB |
| 3:00 | Ten Minutes FLAC 24 | flac | — | no | no | 271 MB | 194 MB | 275 MB | 81 MB | 1.8 s | helper | 610 MB |
| 3:15 | Ten Minutes Vorbis | ogg | — | no | no | 261 MB | 194 MB | 277 MB | 82 MB | 2.4 s | helper | 607 MB |
| 7:09 | Ten Minutes FLAC 24 | flac | — | no | no | 204 MB | 204 MB | 285 MB | 81 MB | 2.0 s | helper | 628 MB |
| 7:16 | Ten Minutes FLAC 16 | flac | — | no | no | 283 MB | 203 MB | 290 MB | 87 MB | 3.4 s | helper | 621 MB |
| 7:30 | Ten Minutes Opus | ogg | — | no | yes | 287 MB | 287 MB | 289 MB | 2 MB | 3.2 s | helper | 567 MB |
| 7:45 | Ten Minutes MP3 V0 | mp3 | — | no | no | 444 MB | 375 MB | 452 MB | 77 MB | 3.1 s | helper | 586 MB |
| 11:35 | Ten Minutes FLAC 16 | flac | — | no | no | 208 MB | 205 MB | 290 MB | 85 MB | 2.7 s | helper | 626 MB |
| 11:45 | Ten Minutes AIFF | aiff | — | no | no | 287 MB | 287 MB | 287 MB | 1 MB | 1.1 s | helper | 289 MB |
| 12:00 | Ten Minutes FLAC 16 | flac | — | no | no | 281 MB | 207 MB | 292 MB | 85 MB | 2.8 s | helper | 622 MB |
| 12:15 | Ten Minutes FLAC 24 | flac | — | no | no | 289 MB | 218 MB | 298 MB | 80 MB | 1.6 s | helper | 612 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 1 (1) | 1 MB | 1 MB | 287 MB | — | 289 MB | 289 MB |
| flac | 6 (6) | 81 MB | 87 MB | 298 MB | — | 621 MB | 628 MB |
| m4a | 1 (0) | — | — | 173 MB | — | 1,185 MB | 1,185 MB |
| mp3 | 1 (1) | 77 MB | 77 MB | 452 MB | — | 586 MB | 586 MB |
| ogg | 4 (3) | 82 MB | 161 MB | 289 MB | — | 607 MB | 611 MB |
| wav | 1 (1) | 74 MB | 74 MB | 265 MB | — | 390 MB | 390 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 459 MB |
| 15:00 | Stop | 217 MB |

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
- Prepare's audition loaded during the set: 7.2 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 3.3 s to load "Ten Minutes M4A" while the set needed the memory."

