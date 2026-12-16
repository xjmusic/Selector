# Renderer memory, windows, 2026-12-16

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-16. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 90ae4c4), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** soak of 2.5 hours (150 minutes) at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 30 s: 269 accepted, refused: 1 × "Reroll refused: the next record locks in within 13 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 15 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 17 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 11 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 4 beats, too soon to load another record before it.", 23 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 1 × "Reroll refused: the next record locks in within 9 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 2 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 1 beat, too soon to load another record before it."; 9 preparations caught by the 10-second samples (a preparation lasts a few seconds; most fall between two samples)
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 10000 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 900 samples over 8990.0 s of session (largest gap between samples: 10060 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 197 MB | ≤ 400 MB | met |
| 95th percentile | 275 MB | | |
| peak | 447 MB at 120:14 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 85 MB median.
Whole app (every Electron process), private bytes: median 594 MB, peak 1,303 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 197 MB | 275 MB | 447 MB |
| decode helper, while one was running or waiting (31.3% of samples) | 24 MB | 28 MB | 628 MB |
| whole app | 594 MB | 760 MB | 1,303 MB |

Helper isolation: **held**. 78 distinct helper pids over 283 samples, none of them the app window's (pid 31884).

| other processes | median | peak |
|---|---|---|
| Browser | 83 MB | 131 MB |
| Decoder helper | 24 MB | 628 MB |
| GPU | 236 MB | 483 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 890 samples in which nothing was being decoded or prepared: renderer 197 MB (median), of which audio on the decks 73 MB (median 1 decks; at most 146 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 125 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 318 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 72 |
| loads that waited | 2 (total 3.8 s, longest 2.1 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 59 |

Lock-in: 33 of 33 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 2, longest 2.1 s (limit 10 s).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## Soak

2.5 hours (session 9000.1 s), sampled every 10 s. Growth is the least-squares slope of the per-minute medians from the end of the 30-minute warm-up to Stop (± one standard error). Target (issue #16, #2 workstream 5): the renderer grows less than 1 MB/h and peaks at most 700 MB.

| | growth after warm-up | per-minute medians | |
|---|---|---|---|
| app renderer | -0.32 ± 5.70 MB/h | 120 | met |
| app renderer less the audio the app holds (no deck-to-deck noise) | 2.21 ± 0.39 MB/h | 120 | reported |
| decode helper (minutes with one) | 0.10 ± 0.28 MB/h | 56 | reported |
| whole app | -41.32 ± 12.71 MB/h | 120 | reported |

| hour | renderer median | renderer peak | samples |
|---|---|---|---|
| 0–1 | 193 MB | 439 MB | 360 |
| 1–2 | 198 MB | 374 MB | 360 |
| 2–3 | 198 MB | 447 MB | 180 |

Audio discontinuities: not measured by this harness (the app plays to the output device; catching a glitch live needs a loopback capture). The offline smoke checks count them on rendered audio.

## What the renderer held at its peak

At 120:14, 447 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 67 MB |
| Deck (scheduled) | Ten Minutes FLAC 24 (FLAC 24/48) | 72 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **313 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 134 MB |

Against the 85 MB the renderer held before the session, "everything else" is 49 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 103:04: 276 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 72 MB |
| Deck (audible) | Ten Minutes FLAC 16 (FLAC 16/44.1) | 73 MB |
| **Audio the app holds (sum of the above)** | | **145 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 131 MB |

Against the 85 MB the renderer held before the session, "everything else" is 46 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

9 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:04 | Ten Minutes FLAC 16 | flac | — | no | no | 85 MB | 85 MB | 172 MB | 87 MB | 0.0 s | helper | 620 MB |
| 20:54 | Ten Minutes Opus | ogg | — | no | no | 189 MB | 189 MB | 190 MB | 1 MB | 0.0 s | helper | 424 MB |
| 52:14 | Ten Minutes MP3 V0 | mp3 | — | no | no | 193 MB | 191 MB | 191 MB | 0 MB | 0.0 s | helper | — |
| 74:44 | Ten Minutes FLAC 24 | flac | — | no | no | 197 MB | 196 MB | 196 MB | 0 MB | 0.0 s | helper | 628 MB |
| 83:44 | Ten Minutes M4A | m4a | — | no | no | 196 MB | 193 MB | 193 MB | 0 MB | 0.0 s | helper | 601 MB |
| 106:14 | Ten Minutes MP3 V0 | mp3 | — | no | no | 199 MB | 199 MB | 202 MB | 3 MB | 0.0 s | helper | 591 MB |
| 119:34 | Ten Minutes Vorbis | ogg | — | no | no | 191 MB | 191 MB | 194 MB | 3 MB | 0.0 s | helper | 511 MB |
| 128:34 | Ten Minutes FLAC 16 | flac | — | no | no | 196 MB | 196 MB | 197 MB | 1 MB | 0.0 s | helper | 621 MB |
| 137:34 | Ten Minutes Opus | ogg | — | no | no | 196 MB | 196 MB | 199 MB | 4 MB | 0.0 s | helper | 20 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| flac | 3 (3) | 1 MB | 87 MB | 197 MB | — | 621 MB | 628 MB |
| m4a | 1 (1) | 0 MB | 0 MB | 193 MB | — | 601 MB | 601 MB |
| mp3 | 2 (2) | 0 MB | 3 MB | 202 MB | — | 591 MB | 591 MB |
| ogg | 3 (3) | 3 MB | 4 MB | 199 MB | — | 424 MB | 511 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves. A drift above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift").

| format | preparations | decoded record | helper peak | predicted spike | measured factor | estimated factor | drift | |
|---|---|---|---|---|---|---|---|---|
| flac | 3 | 230 MB | 621 MB | 713 MB | 2.70 | 3.10 | -13% | within 20% |
| m4a | 1 | 230 MB | 601 MB | 1,281 MB | 2.61 | 5.56 | -53% | **FLAGGED** |
| mp3 | 1 | 230 MB | 591 MB | 680 MB | 2.57 | 2.95 | -13% | within 20% |
| ogg | 3 | 230 MB | 424 MB | 678 MB | 1.84 | 2.94 | -38% | **FLAGGED** |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 30:00 | Prepare opened on Ten Minutes FLAC 16 (FLAC 16/44.1) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 439 MB |
| 60:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 367 MB |
| 90:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 374 MB |
| 120:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 447 MB |
| 150:00 | Stop | 121 MB |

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
- Prepare's audition loaded during the set: 14.2 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 2. "engine: Prepare waited 2.1 s to load "Ten Minutes FLAC 16" while the set needed the memory."; "engine: Prepare waited 1.7 s to load "Ten Minutes M4A" while the set needed the memory."

