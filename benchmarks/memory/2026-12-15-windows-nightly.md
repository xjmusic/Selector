# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 69452a3), Electron 45.7.0, built app run hidden
- **Machine:** AMD EPYC 7763 64-Core Processor (4 threads), 16 GiB RAM, win32 10.0.26100
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 14 preparations
- **Cue output:** none on this machine; Prepare not opened
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 5,488 samples over 900.5 s of session (largest gap between samples: 972 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 211 MB | ≤ 400 MB | met |
| 95th percentile | 279 MB | | |
| peak | 286 MB at 12:03 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 86 MB median.
Whole app (every Electron process), private bytes: median 417 MB, peak 1,544 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 211 MB | 279 MB | 286 MB |
| decode helper, while one was running or waiting (53.5% of samples) | 23 MB | 425 MB | 1,183 MB |
| whole app | 417 MB | 510 MB | 1,544 MB |

Helper isolation: **held**. 21 distinct helper pids over 3,132 samples, none of them the app window's (pid 3176).

| other processes | median | peak |
|---|---|---|
| Browser | 87 MB | 131 MB |
| Decoder helper | 23 MB | 1,183 MB |
| GPU | 20 MB | 20 MB |
| Utility: audio.mojom.AudioService | 10 MB | 10 MB |
| Utility: network.mojom.NetworkService | 12 MB | 12 MB |
| Utility: video_capture.mojom.VideoCaptureService | 15 MB | 15 MB |

## Steady state

Over the 5,092 samples in which nothing was being decoded or prepared: renderer 245 MB (median), of which audio on the decks 125 MB (median 2 decks; at most 133 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 140 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (16 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 205 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 14 |
| loads that waited | 0 (total 0.0 s, longest 0.0 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 11 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 12:03, 286 MB (no blend playing; session playing; screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 66 MB |
| Deck (scheduled) | Ten Minutes FLAC 24 (FLAC 24/48) | 67 MB |
| **Audio the app holds (sum of the above)** | | **133 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 154 MB |

Against the 86 MB the renderer held before the session, "everything else" is 68 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 12:55: 283 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 66 MB |
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 67 MB |
| **Audio the app holds (sum of the above)** | | **133 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 150 MB |

Against the 86 MB the renderer held before the session, "everything else" is 64 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

14 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes MP3 V0 | mp3 | — | no | yes | 97 MB | 96 MB | 169 MB | 73 MB | 2.3 s | helper | 565 MB |
| 0:02 | Ten Minutes Vorbis | ogg | — | no | no | 98 MB | 98 MB | 246 MB | 148 MB | 2.9 s | helper | 615 MB |
| 2:43 | Ten Minutes Vorbis | ogg | — | no | yes | 184 MB | 184 MB | 187 MB | 2 MB | 2.0 s | helper | 447 MB |
| 2:45 | Ten Minutes MP3 320 | mp3 | — | no | no | 186 MB | 186 MB | 262 MB | 76 MB | 2.4 s | helper | 446 MB |
| 3:00 | Ten Minutes FLAC 24 | flac | — | no | no | 258 MB | 191 MB | 262 MB | 71 MB | 2.9 s | helper | 641 MB |
| 3:15 | Ten Minutes Vorbis | ogg | — | no | no | 262 MB | 262 MB | 267 MB | 5 MB | 2.4 s | helper | 447 MB |
| 7:09 | Ten Minutes FLAC 16 | flac | — | no | no | 201 MB | 201 MB | 276 MB | 75 MB | 2.0 s | helper | 619 MB |
| 7:15 | Ten Minutes M4A | m4a | — | no | no | 275 MB | 207 MB | 277 MB | 70 MB | 2.0 s | helper | 1,183 MB |
| 7:31 | Ten Minutes AIFF | aiff | — | no | no | 273 MB | 206 MB | 279 MB | 73 MB | 0.3 s | helper | 266 MB |
| 7:45 | Ten Minutes Opus | ogg | — | no | no | 277 MB | 206 MB | 209 MB | 3 MB | 3.0 s | helper | 584 MB |
| 11:36 | Ten Minutes AIFF | aiff | — | no | no | 202 MB | 202 MB | 279 MB | 77 MB | 1.2 s | helper | 385 MB |
| 11:45 | Ten Minutes M4A | m4a | — | no | no | 277 MB | 209 MB | 279 MB | 70 MB | 2.0 s | helper | 872 MB |
| 12:00 | Ten Minutes FLAC 24 | flac | — | no | no | 276 MB | 209 MB | 286 MB | 77 MB | 3.0 s | helper | 642 MB |
| 12:15 | Ten Minutes WAV | wav | — | no | no | 279 MB | 211 MB | 213 MB | 3 MB | 1.0 s | helper | 277 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 2 (2) | 73 MB | 77 MB | 279 MB | — | 266 MB | 385 MB |
| flac | 3 (3) | 75 MB | 77 MB | 286 MB | — | 641 MB | 642 MB |
| m4a | 2 (2) | 70 MB | 70 MB | 279 MB | — | 872 MB | 1,183 MB |
| mp3 | 2 (1) | 76 MB | 76 MB | 262 MB | — | 446 MB | 565 MB |
| ogg | 4 (3) | 5 MB | 148 MB | 267 MB | — | 447 MB | 615 MB |
| wav | 1 (1) | 3 MB | 3 MB | 213 MB | — | 277 MB | 277 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 15:00 | Stop | 274 MB |

## Decode helper against the app window (golden check)

Before the session, every record of the crate was decoded (whole) and prepared (its first play, 126 BPM) once in a decode helper and once in the app window, at 44100 Hz, and the results compared by SHA-256 of their samples (the deck's with its span).

| record | format | decode: same | decoded | prepare: same | prepared | helper stages |
|---|---|---|---|---|---|---|
| Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | mp3 | yes | 8fbee2a78e25… 2 × 26,460,000 at 44100 Hz | yes | 9b24d953b66f… 2 × 16,154,251 at 44100 Hz | decoding → stretching |
| Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | mp3 | yes | c99b02c4232a… 2 × 26,460,000 at 44100 Hz | yes | f8c8f3ac009a… 2 × 16,490,250 at 44100 Hz | decoding → stretching |
| Ten Minutes M4A (M4A AAC 256, 44.1k) | m4a | yes | 02f28e5f2593… 2 × 26,460,000 at 44100 Hz | yes | 53e89c33e6e9… 2 × 16,490,250 at 44100 Hz | decoding → stretching |
| Ten Minutes FLAC 16 (FLAC 16/44.1) | flac | yes | d780446d8793… 2 × 26,460,000 at 44100 Hz | yes | 87211f887749… 2 × 16,826,251 at 44100 Hz | decoding → stretching |
| Ten Minutes FLAC 24 (FLAC 24/48) | flac | yes | 8db962a86ff2… 2 × 26,459,999 at 44100 Hz | yes | a803d06cdcf2… 2 × 16,826,250 at 44100 Hz | decoding → stretching |
| Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | ogg | yes | 191fc42843e0… 2 × 26,460,000 at 44100 Hz | yes | b2752ca50cd5… 2 × 16,154,251 at 44100 Hz | decoding → stretching |
| Ten Minutes Opus (Ogg Opus 192, 48k) | ogg | yes | 9f8558f7f587… 2 × 26,459,999 at 44100 Hz | yes | 65f3b3ef0935… 2 × 16,490,250 at 44100 Hz | decoding → stretching |
| Ten Minutes WAV (WAV 16/44.1) | wav | yes | 6fb3321b250a… 2 × 26,460,000 at 44100 Hz | yes | 0884f457572b… 2 × 16,826,251 at 44100 Hz | decoding → stretching |
| Ten Minutes AIFF (AIFF 16/44.1) | aiff | yes | 56ad8cf20466… 2 × 26,460,000 at 44100 Hz | yes | 92e187338546… 2 × 16,490,250 at 44100 Hz | decoding → stretching |

## Notes

- This machine has no second audio output (1 listed), so Prepare was not opened with a cue output mid-set.
- No alert was shown during the session (no late deck, no record running out).

