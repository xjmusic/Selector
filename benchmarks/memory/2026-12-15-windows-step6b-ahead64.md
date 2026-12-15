# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 0d8fb42), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 8 preparations
- **Preparation:** decks after the current one prepared lazily, from 64 beats (at least the lock lead + 32) before their transition (--prepare-ahead)
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 18,010 samples over 900.8 s of session (largest gap between samples: 288 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 202 MB | ≤ 400 MB | met |
| 95th percentile | 283 MB | | |
| peak | 444 MB at 7:49 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 86 MB median.
Whole app (every Electron process), private bytes: median 718 MB, peak 1,928 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 202 MB | 283 MB | 444 MB |
| decode helper, while one was running or waiting (32.2% of samples) | 23 MB | 223 MB | 1,189 MB |
| whole app | 718 MB | 862 MB | 1,928 MB |

Helper isolation: **held**. 15 distinct helper pids over 5,993 samples, none of them the app window's (pid 28512).

| other processes | median | peak |
|---|---|---|
| Browser | 84 MB | 118 MB |
| Decoder helper | 23 MB | 1,189 MB |
| GPU | 302 MB | 689 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 17,650 samples in which nothing was being decoded or prepared: renderer 202 MB (median), of which audio on the decks 72 MB (median 1 decks; at most 144 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 133 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 318 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 9 |
| loads that waited | 0 (total 0.0 s, longest 0.0 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 8 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 7:49, 444 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 72 MB |
| Deck (scheduled) | Ten Minutes FLAC 24 (FLAC 24/48) | 72 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **318 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 127 MB |

Against the 86 MB the renderer held before the session, "everything else" is 41 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 13:15: 290 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 67 MB |
| Deck (audible) | Ten Minutes FLAC 16 (FLAC 16/44.1) | 73 MB |
| **Audio the app holds (sum of the above)** | | **140 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 150 MB |

Against the 86 MB the renderer held before the session, "everything else" is 64 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

8 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes Vorbis | ogg | — | no | yes | 92 MB | 92 MB | 174 MB | 82 MB | 2.1 s | helper | 614 MB |
| 0:02 | Ten Minutes M4A | m4a | — | no | no | 95 MB | 95 MB | 253 MB | 159 MB | 2.2 s | helper | 1,185 MB |
| 3:20 | Ten Minutes M4A | m4a | — | no | no | 184 MB | 181 MB | 267 MB | 87 MB | 2.1 s | helper | 1,186 MB |
| 3:30 | Ten Minutes MP3 320 | mp3 | — | no | no | 263 MB | 191 MB | 274 MB | 83 MB | 2.2 s | helper | 595 MB |
| 7:47 | Ten Minutes FLAC 24 | flac | — | no | no | 367 MB | 365 MB | 444 MB | 79 MB | 1.6 s | helper | 609 MB |
| 8:00 | Ten Minutes AIFF | aiff | — | no | no | 276 MB | 276 MB | 279 MB | 2 MB | 0.8 s | helper | 284 MB |
| 12:14 | Ten Minutes M4A | m4a | — | no | yes | 203 MB | 203 MB | 204 MB | 1 MB | 1.4 s | helper | 1,185 MB |
| 12:15 | Ten Minutes FLAC 16 | flac | — | no | no | 198 MB | 198 MB | 285 MB | 86 MB | 2.1 s | helper | 627 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 1 (1) | 2 MB | 2 MB | 279 MB | — | 284 MB | 284 MB |
| flac | 2 (2) | 79 MB | 86 MB | 444 MB | — | 609 MB | 627 MB |
| m4a | 3 (2) | 87 MB | 159 MB | 267 MB | — | 1,185 MB | 1,186 MB |
| mp3 | 1 (1) | 83 MB | 83 MB | 274 MB | — | 595 MB | 595 MB |
| ogg | 1 (0) | — | — | 174 MB | — | 614 MB | 614 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 444 MB |
| 15:00 | Stop | 216 MB |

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

