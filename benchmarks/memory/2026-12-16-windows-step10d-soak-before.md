# Renderer memory, windows, 2026-12-16

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-16. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit b3bf65c), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** soak of 2.5 hours (150 minutes) at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 30 s: 272 accepted, refused: 1 × "Reroll refused: the next record locks in within 17 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 10 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 2 beats, too soon to load another record before it.", 19 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 1 × "Reroll refused: the next record locks in within 5 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 7 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 1 beat, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 11 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 3 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 16 beats, too soon to load another record before it."; 8 preparations caught by the 10-second samples (a preparation lasts a few seconds; most fall between two samples)
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 10000 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 900 samples over 8990.0 s of session (largest gap between samples: 10016 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 236 MB | ≤ 400 MB | met |
| 95th percentile | 315 MB | | |
| peak | 482 MB at 120:14 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Whole app (every Electron process), private bytes: median 769 MB, peak 1,406 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 236 MB | 315 MB | 482 MB |
| decode helper, while one was running or waiting (31.7% of samples) | 25 MB | 28 MB | 630 MB |
| whole app | 769 MB | 937 MB | 1,406 MB |

Helper isolation: **held**. 78 distinct helper pids over 286 samples, none of them the app window's (pid 11580).

| other processes | median | peak |
|---|---|---|
| Browser | 84 MB | 145 MB |
| Decoder helper | 25 MB | 630 MB |
| GPU | 400 MB | 683 MB |
| Utility: audio.mojom.AudioService | 11 MB | 11 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 890 samples in which nothing was being decoded or prepared: renderer 236 MB (median), of which audio on the decks 73 MB (median 1 decks; at most 146 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 152 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 319 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 76 |
| loads that waited | 2 (total 4.4 s, longest 2.3 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 61 |

Lock-in: 33 of 33 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 2, longest 2.3 s (limit 10 s).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## Soak

2.5 hours (session 9000.3 s), sampled every 10 s. Growth is the least-squares slope of the per-minute medians from the end of the 30-minute warm-up to Stop (± one standard error). Target (issue #16, #2 workstream 5): the renderer grows less than 1 MB/h and peaks at most 700 MB.

| | growth after warm-up | per-minute medians | |
|---|---|---|---|
| app renderer | 15.08 ± 5.73 MB/h | 120 | **MISSED** |
| app renderer less the audio the app holds (no deck-to-deck noise) | 17.31 ± 0.43 MB/h | 120 | reported |
| decode helper (minutes with one) | 9.20 ± 6.78 MB/h | 58 | reported |
| whole app | 65.75 ± 14.41 MB/h | 120 | reported |

| hour | renderer median | renderer peak | samples |
|---|---|---|---|
| 0–1 | 213 MB | 450 MB | 360 |
| 1–2 | 231 MB | 405 MB | 360 |
| 2–3 | 241 MB | 482 MB | 180 |

Audio discontinuities: not measured by this harness (the app plays to the output device; catching a glitch live needs a loopback capture). The offline smoke checks count them on rendered audio.

## What the renderer held at its peak

At 120:14, 482 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes M4A (M4A AAC 256, 44.1k) | 72 MB |
| Deck (scheduled) | Ten Minutes FLAC 16 (FLAC 16/44.1) | 73 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **318 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 163 MB |

The highest point during a blend, at 138:44: 323 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes FLAC 24 (FLAC 24/48) | 72 MB |
| Deck (audible) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 72 MB |
| **Audio the app holds (sum of the above)** | | **144 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 178 MB |

## Each preparation

8 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:04 | Ten Minutes FLAC 16 | flac | — | no | no | 84 MB | 84 MB | 168 MB | 84 MB | 0.0 s | helper | 50 MB |
| 25:14 | Ten Minutes FLAC 24 | flac | — | no | no | 203 MB | 203 MB | 204 MB | 1 MB | 0.0 s | helper | 630 MB |
| 34:14 | Ten Minutes MP3 320 | mp3 | — | no | no | 207 MB | 207 MB | 208 MB | 1 MB | 0.0 s | helper | 153 MB |
| 56:44 | Ten Minutes FLAC 16 | flac | — | no | no | 217 MB | 217 MB | 219 MB | 2 MB | 0.0 s | helper | 491 MB |
| 88:04 | Ten Minutes MP3 V0 | mp3 | — | no | no | 222 MB | 222 MB | 229 MB | 7 MB | 0.0 s | helper | — |
| 97:14 | Ten Minutes Opus | ogg | — | no | no | 221 MB | 221 MB | 225 MB | 3 MB | 0.0 s | helper | 255 MB |
| 110:34 | Ten Minutes FLAC 24 | flac | — | no | no | 230 MB | 230 MB | 232 MB | 2 MB | 0.0 s | helper | 630 MB |
| 132:54 | Ten Minutes FLAC 24 | flac | — | no | no | 236 MB | 236 MB | 236 MB | 1 MB | 0.0 s | helper | 253 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| flac | 5 (5) | 2 MB | 84 MB | 236 MB | — | 491 MB | 630 MB |
| mp3 | 2 (2) | 1 MB | 7 MB | 229 MB | — | 153 MB | 153 MB |
| ogg | 1 (1) | 3 MB | 3 MB | 225 MB | — | 255 MB | 255 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves. A drift above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift").

| format | preparations | decoded record | helper peak | predicted spike | measured factor | estimated factor | drift | |
|---|---|---|---|---|---|---|---|---|
| flac | 5 | 230 MB | 491 MB | 716 MB | 2.13 | 3.11 | -31% | **FLAGGED** |
| mp3 | 1 | 230 MB | 153 MB | 684 MB | 0.67 | 2.97 | -78% | **FLAGGED** |
| ogg | 1 | 230 MB | 255 MB | 678 MB | 1.11 | 2.94 | -62% | **FLAGGED** |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 30:00 | Prepare opened on Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 450 MB |
| 60:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 392 MB |
| 90:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 405 MB |
| 120:00 | Prepare opened on Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 482 MB |
| 150:00 | Stop | 166 MB |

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
- Audio-memory lines in the session log: 2. "engine: Prepare waited 2.3 s to load "Ten Minutes MP3 320" while the set needed the memory."; "engine: Prepare waited 2.2 s to load "Ten Minutes MP3 320" while the set needed the memory."

