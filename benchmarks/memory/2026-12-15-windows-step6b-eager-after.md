# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 0d8fb42), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 55 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 17,983 samples over 900.0 s of session (largest gap between samples: 291 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 287 MB | ≤ 400 MB | met |
| 95th percentile | 314 MB | | |
| peak | 487 MB at 7:36 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 88 MB median.
Whole app (every Electron process), private bytes: median 813 MB, peak 2,155 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 287 MB | 314 MB | 487 MB |
| decode helper, while one was running or waiting (99.0% of samples) | 25 MB | 488 MB | 1,187 MB |
| whole app | 813 MB | 1,185 MB | 2,155 MB |

Helper isolation: **held**. 60 distinct helper pids over 18,004 samples, none of them the app window's (pid 8464).

| other processes | median | peak |
|---|---|---|
| Browser | 84 MB | 132 MB |
| Decoder helper | 25 MB | 1,187 MB |
| GPU | 316 MB | 821 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 15 MB | 15 MB |

## Steady state

Over the 13,782 samples in which nothing was being decoded or prepared: renderer 288 MB (median), of which audio on the decks 144 MB (median 2 decks; at most 212 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 145 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 318 MB |
| ledger peak (every change, since the app started) | 390 MB (within the limit) |
| loads admitted | 56 |
| loads that waited | 4 (total 30.7 s, longest 13.6 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 44 |

Lock-in: 2 of 3 upcoming records had their deck ready when they were locked in; not ready: 8:01 (preparing).

## What the renderer held at its peak

At 7:36, 487 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 72 MB |
| Deck (scheduled) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 72 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **317 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 170 MB |

Against the 88 MB the renderer held before the session, "everything else" is 83 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 12:59: 368 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 73 MB |
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 72 MB |
| Deck (scheduled) | Ten Minutes AIFF (AIFF 16/44.1) | 67 MB |
| **Audio the app holds (sum of the above)** | | **212 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 156 MB |

Against the 88 MB the renderer held before the session, "everything else" is 68 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

55 preparations ran (6 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes WAV | wav | — | no | yes | 97 MB | 97 MB | 175 MB | 78 MB | 0.8 s | helper | 258 MB |
| 0:01 | Ten Minutes MP3 V0 | mp3 | — | no | no | 101 MB | 101 MB | 261 MB | 160 MB | 2.4 s | helper | 591 MB |
| 0:15 | Ten Minutes AIFF | aiff | — | no | no | 261 MB | 189 MB | 264 MB | 75 MB | 1.0 s | helper | 288 MB |
| 0:30 | Ten Minutes Vorbis | ogg | — | no | no | 260 MB | 194 MB | 274 MB | 80 MB | 2.6 s | helper | 609 MB |
| 0:45 | Ten Minutes M4A | m4a | — | no | no | 274 MB | 195 MB | 275 MB | 79 MB | 2.1 s | helper | 1,184 MB |
| 1:00 | Ten Minutes MP3 320 | mp3 | — | no | no | 276 MB | 204 MB | 280 MB | 76 MB | 2.1 s | helper | 590 MB |
| 1:15 | Ten Minutes Opus | ogg | — | no | no | 277 MB | 195 MB | 275 MB | 80 MB | 2.3 s | helper | 566 MB |
| 1:30 | Ten Minutes FLAC 16 | flac | — | no | no | 282 MB | 203 MB | 289 MB | 85 MB | 2.1 s | helper | 622 MB |
| 1:45 | Ten Minutes FLAC 24 | flac | — | no | no | 292 MB | 292 MB | 294 MB | 2 MB | 1.7 s | helper | 609 MB |
| 2:00 | Ten Minutes Vorbis | ogg | — | no | no | 290 MB | 219 MB | 296 MB | 77 MB | 2.4 s | helper | 612 MB |
| 2:15 | Ten Minutes AIFF | aiff | — | no | no | 257 MB | 186 MB | 261 MB | 74 MB | 0.8 s | helper | 284 MB |
| 2:30 | Ten Minutes FLAC 16 | flac | — | no | no | 254 MB | 188 MB | 269 MB | 81 MB | 2.0 s | helper | 621 MB |
| 2:45 | Ten Minutes MP3 320 | mp3 | — | no | no | 263 MB | 192 MB | 272 MB | 80 MB | 2.5 s | helper | 593 MB |
| 3:00 | Ten Minutes MP3 V0 | mp3 | — | no | no | 268 MB | 192 MB | 274 MB | 83 MB | 2.3 s | helper | 586 MB |
| 3:15 | Ten Minutes FLAC 16 | flac | — | no | no | 271 MB | 199 MB | 281 MB | 81 MB | 2.2 s | helper | 619 MB |
| 3:30 | Ten Minutes Vorbis | ogg | — | no | no | 272 MB | 193 MB | 282 MB | 90 MB | 2.2 s | helper | 608 MB |
| 4:36 | Ten Minutes FLAC 16 | flac | — | no | no | 279 MB | 225 MB | 301 MB | 76 MB | 2.1 s | helper | 627 MB |
| 4:45 | Ten Minutes AIFF | aiff | — | no | no | 293 MB | 293 MB | 295 MB | 2 MB | 0.8 s | helper | 388 MB |
| 5:00 | Ten Minutes FLAC 24 | flac | — | no | no | 285 MB | 216 MB | 298 MB | 82 MB | 1.5 s | helper | 613 MB |
| 5:15 | Ten Minutes Opus | ogg | — | no | no | 300 MB | 223 MB | 302 MB | 80 MB | 2.5 s | helper | 568 MB |
| 5:30 | Ten Minutes MP3 320 | mp3 | — | no | no | 305 MB | 232 MB | 309 MB | 77 MB | 2.4 s | helper | 591 MB |
| 5:45 | Ten Minutes FLAC 24 | flac | — | no | no | 306 MB | 229 MB | 311 MB | 83 MB | 1.7 s | helper | 612 MB |
| 6:00 | Ten Minutes MP3 V0 | mp3 | — | no | no | 308 MB | 232 MB | 313 MB | 81 MB | 2.3 s | helper | 586 MB |
| 6:15 | Ten Minutes FLAC 24 | flac | — | no | no | 307 MB | 235 MB | 314 MB | 79 MB | 1.5 s | helper | 609 MB |
| 6:30 | Ten Minutes M4A | m4a | — | no | no | 309 MB | 230 MB | 310 MB | 80 MB | 2.1 s | helper | 1,184 MB |
| 6:45 | Ten Minutes AIFF | aiff | — | no | no | 305 MB | 233 MB | 308 MB | 75 MB | 0.8 s | helper | 288 MB |
| 7:00 | Ten Minutes M4A | m4a | — | no | no | 302 MB | 237 MB | 315 MB | 78 MB | 2.1 s | helper | 1,184 MB |
| 7:15 | Ten Minutes MP3 V0 | mp3 | — | no | no | 306 MB | 231 MB | 313 MB | 83 MB | 2.4 s | helper | 586 MB |
| 7:30 | Ten Minutes MP3 320 | mp3 | — | no | yes | 306 MB | 237 MB | 313 MB | 77 MB | 2.4 s | helper | 591 MB |
| 7:45 | Ten Minutes FLAC 16 | flac | — | no | no | 445 MB | 374 MB | 451 MB | 78 MB | 2.0 s | helper | 619 MB |
| 8:00 | Ten Minutes MP3 V0 | mp3 | — | no | no | 279 MB | 209 MB | 291 MB | 82 MB | 2.4 s | helper | 590 MB |
| 8:16 | Ten Minutes AIFF | aiff | — | yes | no | 288 MB | 283 MB | 356 MB | 73 MB | 0.8 s | helper | 295 MB |
| 8:54 | Ten Minutes MP3 320 | mp3 | — | no | no | 294 MB | 226 MB | 303 MB | 77 MB | 2.3 s | helper | 590 MB |
| 9:00 | Ten Minutes FLAC 16 | flac | — | no | no | 295 MB | 219 MB | 304 MB | 85 MB | 2.1 s | helper | 620 MB |
| 9:15 | Ten Minutes FLAC 24 | flac | — | no | no | 299 MB | 228 MB | 305 MB | 77 MB | 1.6 s | helper | 584 MB |
| 9:30 | Ten Minutes Opus | ogg | — | no | no | 299 MB | 220 MB | 301 MB | 80 MB | 2.1 s | helper | 570 MB |
| 9:45 | Ten Minutes M4A | m4a | — | no | no | 289 MB | 211 MB | 289 MB | 78 MB | 2.1 s | helper | 1,185 MB |
| 10:00 | Ten Minutes AIFF | aiff | — | no | no | 288 MB | 215 MB | 289 MB | 74 MB | 0.9 s | helper | 288 MB |
| 10:15 | Ten Minutes M4A | m4a | — | no | no | 285 MB | 213 MB | 290 MB | 78 MB | 2.1 s | helper | 1,184 MB |
| 10:30 | Ten Minutes MP3 320 | mp3 | — | no | no | 292 MB | 291 MB | 291 MB | 0 MB | 2.3 s | helper | 590 MB |
| 10:45 | Ten Minutes M4A | m4a | — | no | no | 287 MB | 218 MB | 294 MB | 76 MB | 1.9 s | helper | 1,187 MB |
| 11:00 | Ten Minutes AIFF | aiff | — | no | no | 290 MB | 290 MB | 290 MB | 0 MB | 0.8 s | helper | 286 MB |
| 11:15 | Ten Minutes FLAC 16 | flac | — | no | no | 284 MB | 212 MB | 294 MB | 82 MB | 2.2 s | helper | 619 MB |
| 11:30 | Ten Minutes AIFF | aiff | — | no | no | 291 MB | 218 MB | 289 MB | 71 MB | 0.8 s | helper | 364 MB |
| 11:45 | Ten Minutes FLAC 16 | flac | — | no | no | 284 MB | 211 MB | 294 MB | 82 MB | 2.0 s | helper | 619 MB |
| 12:00 | Ten Minutes M4A | m4a | — | no | no | 290 MB | 215 MB | 292 MB | 77 MB | 2.1 s | helper | 1,185 MB |
| 12:15 | Ten Minutes Opus | ogg | — | no | no | 289 MB | 218 MB | 294 MB | 77 MB | 2.2 s | helper | 568 MB |
| 12:45 | Ten Minutes AIFF | aiff | — | yes | no | 287 MB | 287 MB | 364 MB | 76 MB | 0.7 s | helper | 284 MB |
| 13:28 | Ten Minutes MP3 320 | mp3 | — | no | yes | 286 MB | 286 MB | 287 MB | 0 MB | 1.6 s | helper | 620 MB |
| 13:30 | Ten Minutes M4A | m4a | — | no | no | 216 MB | 214 MB | 291 MB | 77 MB | 2.2 s | helper | 1,185 MB |
| 13:45 | Ten Minutes MP3 320 | mp3 | — | no | no | 288 MB | 219 MB | 296 MB | 77 MB | 2.6 s | helper | 591 MB |
| 14:00 | Ten Minutes FLAC 16 | flac | — | no | no | 293 MB | 214 MB | 297 MB | 83 MB | 2.3 s | helper | 619 MB |
| 14:15 | Ten Minutes AIFF | aiff | — | no | no | 290 MB | 214 MB | 288 MB | 74 MB | 0.8 s | helper | 287 MB |
| 14:30 | Ten Minutes M4A | m4a | — | no | no | 279 MB | 213 MB | 291 MB | 78 MB | 2.1 s | helper | 1,185 MB |
| 14:45 | Ten Minutes AIFF | aiff | — | no | no | 290 MB | 214 MB | 287 MB | 72 MB | 0.8 s | helper | 287 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 11 (11) | 74 MB | 76 MB | 364 MB | 364 MB | 288 MB | 388 MB |
| flac | 14 (14) | 81 MB | 85 MB | 451 MB | — | 619 MB | 627 MB |
| m4a | 9 (9) | 78 MB | 80 MB | 315 MB | — | 1,185 MB | 1,187 MB |
| mp3 | 13 (11) | 80 MB | 160 MB | 313 MB | — | 590 MB | 620 MB |
| ogg | 7 (7) | 80 MB | 90 MB | 302 MB | — | 570 MB | 612 MB |
| wav | 1 (0) | — | — | 175 MB | — | 258 MB | 258 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 487 MB |
| 15:00 | Stop | 286 MB |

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
- Audio-memory lines in the session log: 4 (3 waits, longest 13.6 s). "engine: Loading "Ten Minutes FLAC 16" waited 5.6 s for the transition to finish."; "engine: Prepare waited 2.4 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Loading "Ten Minutes MP3 320" waited 9.1 s for the transition to finish."; "engine: Loading "Ten Minutes MP3 320" waited 13.6 s for the transition to finish."

