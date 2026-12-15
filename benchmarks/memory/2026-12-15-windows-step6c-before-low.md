# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit fd21734), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 14 preparations
- **Memory tier:** forced to low (SELECTOR_MEMORY_TIER)
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 18,001 samples over 900.5 s of session (largest gap between samples: 240 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 207 MB | ≤ 400 MB | met |
| 95th percentile | 287 MB | | |
| peak | 296 MB at 9:03 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 85 MB median.
Whole app (every Electron process), private bytes: median 741 MB, peak 1,598 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 207 MB | 287 MB | 296 MB |
| decode helper, while one was running or waiting (39.8% of samples) | 25 MB | 251 MB | 1,187 MB |
| whole app | 741 MB | 855 MB | 1,598 MB |

Helper isolation: **held**. 21 distinct helper pids over 7,355 samples, none of them the app window's (pid 38760).

| other processes | median | peak |
|---|---|---|
| Browser | 85 MB | 144 MB |
| Decoder helper | 25 MB | 1,187 MB |
| GPU | 397 MB | 589 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 17,445 samples in which nothing was being decoded or prepared: renderer 207 MB (median), of which audio on the decks 73 MB (median 1 decks; at most 146 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 135 MB.

## Audio-memory ledger

Low tier (forced with SELECTOR_MEMORY_TIER), limit 233 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 218 MB |
| ledger peak (every change, since the app started) | 336 MB (**over the limit**) |
| loads admitted | 14 |
| loads that waited | 0 (total 0.0 s, longest 0.0 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 11 |

Lock-in: 2 of 3 upcoming records had their deck ready when they were locked in; not ready: 8:02 (preparing).

## What the renderer held at its peak

At 9:03, 296 MB (no blend playing; session playing; screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 73 MB |
| **Audio the app holds (sum of the above)** | | **73 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 223 MB |

Against the 85 MB the renderer held before the session, "everything else" is 138 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 9:03: 295 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 16 (FLAC 16/44.1) | 73 MB |
| Deck (audible) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 73 MB |
| **Audio the app holds (sum of the above)** | | **146 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 149 MB |

Against the 85 MB the renderer held before the session, "everything else" is 64 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

14 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes M4A | m4a | — | no | yes | 96 MB | 94 MB | 172 MB | 78 MB | 2.0 s | helper | 1,187 MB |
| 0:02 | Ten Minutes Vorbis | ogg | — | no | no | 95 MB | 95 MB | 261 MB | 166 MB | 2.6 s | helper | 612 MB |
| 2:42 | Ten Minutes FLAC 16 | flac | — | no | no | 198 MB | 198 MB | 282 MB | 84 MB | 2.2 s | helper | 627 MB |
| 2:45 | Ten Minutes AIFF | aiff | — | no | no | 282 MB | 282 MB | 283 MB | 1 MB | 0.8 s | helper | 387 MB |
| 3:00 | Ten Minutes Vorbis | ogg | — | no | no | 253 MB | 188 MB | 266 MB | 79 MB | 2.3 s | helper | 611 MB |
| 3:15 | Ten Minutes FLAC 16 | flac | — | no | no | 265 MB | 189 MB | 276 MB | 87 MB | 2.1 s | helper | 622 MB |
| 7:16 | Ten Minutes Opus | ogg | — | no | no | 203 MB | 200 MB | 284 MB | 84 MB | 2.3 s | helper | 568 MB |
| 7:30 | Ten Minutes AIFF | aiff | — | no | no | 285 MB | 216 MB | 289 MB | 73 MB | 0.8 s | helper | 292 MB |
| 7:45 | Ten Minutes Opus | ogg | — | no | no | 266 MB | 195 MB | 274 MB | 80 MB | 2.3 s | helper | 570 MB |
| 8:00 | Ten Minutes MP3 V0 | mp3 | — | no | no | 281 MB | 205 MB | 286 MB | 80 MB | 2.4 s | helper | 586 MB |
| 11:43 | Ten Minutes MP3 320 | mp3 | — | no | yes | 209 MB | 207 MB | 213 MB | 6 MB | 2.3 s | helper | 595 MB |
| 11:45 | Ten Minutes Opus | ogg | — | no | no | 212 MB | 211 MB | 290 MB | 80 MB | 2.5 s | helper | 569 MB |
| 12:00 | Ten Minutes FLAC 24 | flac | — | no | no | 290 MB | 210 MB | 292 MB | 83 MB | 1.7 s | helper | 610 MB |
| 12:15 | Ten Minutes AIFF | aiff | — | no | no | 288 MB | 216 MB | 289 MB | 73 MB | 0.9 s | helper | 285 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 3 (3) | 73 MB | 73 MB | 289 MB | — | 292 MB | 387 MB |
| flac | 3 (3) | 84 MB | 87 MB | 292 MB | — | 622 MB | 627 MB |
| m4a | 1 (0) | — | — | 172 MB | — | 1,187 MB | 1,187 MB |
| mp3 | 2 (1) | 80 MB | 80 MB | 286 MB | — | 586 MB | 595 MB |
| ogg | 5 (5) | 80 MB | 166 MB | 290 MB | — | 570 MB | 612 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 290 MB |
| 15:00 | Stop | 275 MB |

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
- **Prepare's audition did not load** in the 20 s Prepare was open during the set.

