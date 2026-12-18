# Renderer memory, windows, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit d125b3a), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** soak of 1.25 hours (75 minutes) at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 30 s: 136 accepted, refused: 14 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 5 preparations
- **Cue output:** "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"; Prepare opened once half-way
- **Sampling:** every 10000 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 450 samples over 4490.3 s of session (largest gap between samples: 10920 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 223 MB | ≤ 400 MB | met |
| 95th percentile | 303 MB | | |
| peak | 447 MB at 30:14 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Whole app (every Electron process), private bytes: median 819 MB, peak 1,470 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 223 MB | 303 MB | 447 MB |
| decode helper, while one was running or waiting (33.8% of samples) | 25 MB | 28 MB | 630 MB |
| whole app | 819 MB | 968 MB | 1,470 MB |

Helper isolation: **held**. 43 distinct helper pids over 154 samples, none of them the app window's (pid 47800).

| other processes | median | peak |
|---|---|---|
| Browser | 85 MB | 132 MB |
| Decoder helper | 25 MB | 630 MB |
| GPU | 468 MB | 765 MB |
| Utility: audio.mojom.AudioService | 11 MB | 12 MB |
| Utility: network.mojom.NetworkService | 14 MB | 14 MB |
| Utility: video_capture.mojom.VideoCaptureService | 14 MB | 14 MB |

## Steady state

Over the 444 samples in which nothing was being decoded or prepared: renderer 223 MB (median), of which audio on the decks 73 MB (median 1 decks; at most 146 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 144 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 312 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 39 |
| loads that waited | 1 (total 2.6 s, longest 2.6 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 31 |

Lock-in: 16 of 16 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 1, longest 2.6 s (limit 10 s).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## Soak

1.25 hours (session 4500.5 s), sampled every 10 s. Growth is the least-squares slope of the per-minute medians from the end of the 15-minute warm-up to Stop (± one standard error). Target (issue #16, #2 workstream 5): the renderer grows less than 1 MB/h and peaks at most 700 MB.

| | growth after warm-up | per-minute medians | |
|---|---|---|---|
| app renderer | 22.16 ± 16.20 MB/h | 60 | **MISSED** |
| app renderer less the audio the app holds (no deck-to-deck noise) | 25.01 ± 1.36 MB/h | 60 | reported |
| decode helper (minutes with one) | 26.59 ± 19.99 MB/h | 30 | reported |
| whole app | -31.91 ± 38.68 MB/h | 60 | reported |

| hour | renderer median | renderer peak | samples |
|---|---|---|---|
| 0–1 | 218 MB | 447 MB | 360 |
| 1–2 | 232 MB | 395 MB | 90 |

Audio discontinuities: not measured by this harness (the app plays to the output device; catching a glitch live needs a loopback capture). The offline smoke checks count them on rendered audio.

## What the renderer held at its peak

At 30:14, 447 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 67 MB |
| Deck (scheduled) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 72 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **312 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 135 MB |

The highest point during a blend, at 66:35: 309 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes M4A (M4A AAC 256, 44.1k) | 72 MB |
| Deck (audible) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 72 MB |
| **Audio the app holds (sum of the above)** | | **144 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 165 MB |

## Each preparation

5 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:04 | Ten Minutes Vorbis | ogg | — | no | no | 85 MB | 85 MB | 176 MB | 91 MB | 0.0 s | helper | 420 MB |
| 2:45 | Ten Minutes FLAC 24 | flac | — | no | no | 189 MB | 189 MB | 193 MB | 4 MB | 0.0 s | helper | 555 MB |
| 34:05 | Ten Minutes MP3 320 | mp3 | — | no | no | 214 MB | 211 MB | 211 MB | 0 MB | 0.0 s | helper | 573 MB |
| 56:35 | Ten Minutes FLAC 16 | flac | — | no | no | 220 MB | 220 MB | 225 MB | 5 MB | 0.0 s | helper | 630 MB |
| 69:54 | Ten Minutes Opus | ogg | — | no | no | 230 MB | 228 MB | 228 MB | 0 MB | 0.0 s | helper | 203 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| flac | 2 (2) | 4 MB | 5 MB | 225 MB | — | 555 MB | 630 MB |
| mp3 | 1 (1) | 0 MB | 0 MB | 211 MB | — | 573 MB | 573 MB |
| ogg | 2 (2) | 0 MB | 91 MB | 228 MB | — | 203 MB | 420 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves. A drift above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift").

| format | preparations | decoded record | helper peak | predicted spike | measured factor | estimated factor | drift | |
|---|---|---|---|---|---|---|---|---|
| flac | 2 | 230 MB | 555 MB | 713 MB | 2.41 | 3.10 | -22% | **FLAGGED** |
| mp3 | 1 | 230 MB | 573 MB | 684 MB | 2.48 | 2.97 | -16% | within 20% |
| ogg | 2 | 230 MB | 203 MB | 674 MB | 0.88 | 2.93 | -70% | **FLAGGED** |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 30:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 447 MB |
| 60:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Speakers (3- DualSense Wireless Controller) (054c:0ce6)"), back to Perform after 20 s | 395 MB |
| 75:00 | Stop | 149 MB |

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
- Prepare's audition loaded during the set: 14.6 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 2.6 s to load "Ten Minutes M4A" while the set needed the memory."

