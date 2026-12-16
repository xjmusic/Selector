# Renderer memory, linux, 2026-12-16

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-16. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 44e7721), Electron 45.7.0, built app run hidden
- **Machine:** AMD EPYC 9V45 96-Core Processor (4 threads), 16 GiB RAM, linux 7.0.0-1020-azure
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** soak of 2 hours (120 minutes) at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 30 s: 215 accepted, refused: 16 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 3 × "Reroll refused: the next record locks in within 4 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 12 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 5 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 7 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 1 beat, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 9 beats, too soon to load another record before it."; 8 preparations caught by the 10-second samples (a preparation lasts a few seconds; most fall between two samples)
- **Cue output:** "Null Output"; Prepare opened once half-way
- **Sampling:** every 10000 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private memory (RssAnon), 720 samples over 7190.0 s of session (largest gap between samples: 10005 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 158 MB | ≤ 400 MB | met |
| 95th percentile | 229 MB | | |
| peak | 375 MB at 30:14 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Whole app (every Electron process), private memory (RssAnon): median 275 MB, peak 750 MB.

App renderer, decode helper and whole app side by side (private memory (RssAnon); issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 158 MB | 229 MB | 375 MB |
| decode helper, while one was running or waiting (31.7% of samples) | 19 MB | 21 MB | 444 MB |
| whole app | 275 MB | 379 MB | 750 MB |

Helper isolation: **held**. 67 distinct helper pids over 230 samples, none of them the app window's (pid 4003).

| other processes | median | peak |
|---|---|---|
| Browser | 48 MB | 97 MB |
| Decoder helper | 19 MB | 444 MB |
| GPU | 28 MB | 30 MB |
| Utility: audio.mojom.AudioService | 12 MB | 12 MB |
| Utility: network.mojom.NetworkService | 14 MB | 14 MB |
| Utility: tracing.mojom.TracingService | 13 MB | 17 MB |
| Utility: video_capture.mojom.VideoCaptureService | 11 MB | 11 MB |

## Steady state

Over the 711 samples in which nothing was being decoded or prepared: renderer 159 MB (median), of which audio on the decks 67 MB (median 1 decks; at most 134 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 91 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (16 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 307 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 59 |
| loads that waited | 1 (total 2.4 s, longest 2.4 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 51 |

Lock-in: 26 of 26 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 1, longest 2.4 s (limit 10 s).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## Soak

2 hours (session 7201.7 s), sampled every 10 s. Growth is the least-squares slope of the per-minute medians from the end of the 30-minute warm-up to Stop (± one standard error). Target (issue #16, #2 workstream 5): the renderer grows less than 1 MB/h and peaks at most 700 MB.

| | growth after warm-up | per-minute medians | |
|---|---|---|---|
| app renderer | -0.45 ± 8.07 MB/h | 90 | met |
| app renderer less the audio the app holds (no deck-to-deck noise) | 1.87 ± 0.44 MB/h | 90 | reported |
| decode helper (minutes with one) | -0.23 ± 0.21 MB/h | 43 | reported |
| whole app | 3.49 ± 10.02 MB/h | 90 | reported |

| hour | renderer median | renderer peak | samples |
|---|---|---|---|
| 0–1 | 157 MB | 375 MB | 360 |
| 1–2 | 159 MB | 312 MB | 360 |

Audio discontinuities: not measured by this harness (the app plays to the output device; catching a glitch live needs a loopback capture). The offline smoke checks count them on rendered audio.

## What the renderer held at its peak

At 30:14, 375 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 67 MB |
| Deck (scheduled) | Ten Minutes FLAC 24 (FLAC 24/48) | 67 MB |
| Prepare audition |  | 159 MB |
| **Audio the app holds (sum of the above)** | | **293 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 83 MB |

The highest point during a blend, at 89:54: 230 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes WAV (WAV 16/44.1) | 67 MB |
| Deck (audible) | Ten Minutes FLAC 16 (FLAC 16/44.1) | 67 MB |
| **Audio the app holds (sum of the above)** | | **134 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 96 MB |

## Each preparation

8 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 20:44 | Ten Minutes M4A | m4a | — | no | no | 154 MB | 154 MB | 154 MB | 0 MB | 0.0 s | helper | 305 MB |
| 29:44 | Ten Minutes FLAC 16 | flac | — | no | no | 155 MB | 155 MB | 156 MB | 1 MB | 0.0 s | helper | 24 MB |
| 52:14 | Ten Minutes MP3 320 | mp3 | — | no | no | 156 MB | 156 MB | 157 MB | 1 MB | 0.0 s | helper | 405 MB |
| 61:14 | Ten Minutes FLAC 16 | flac | — | no | no | 155 MB | 155 MB | 156 MB | 1 MB | 0.0 s | helper | 370 MB |
| 74:34 | Ten Minutes FLAC 24 | flac | — | no | no | 157 MB | 157 MB | 157 MB | 0 MB | 0.0 s | helper | 313 MB |
| 92:44 | Ten Minutes M4A | m4a | — | no | no | 158 MB | 158 MB | 160 MB | 2 MB | 0.0 s | helper | 423 MB |
| 106:04 | Ten Minutes FLAC 24 | flac | — | no | no | 160 MB | 158 MB | 158 MB | 0 MB | 0.0 s | helper | 444 MB |
| 119:24 | Ten Minutes FLAC 16 | flac | — | no | no | 158 MB | 158 MB | 162 MB | 3 MB | 0.0 s | helper | 423 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| flac | 5 (5) | 1 MB | 3 MB | 162 MB | — | 370 MB | 444 MB |
| m4a | 2 (2) | 0 MB | 2 MB | 160 MB | — | 305 MB | 423 MB |
| mp3 | 1 (1) | 1 MB | 1 MB | 157 MB | — | 405 MB | 405 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves. A drift above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift").

| format | preparations | decoded record | helper peak | predicted spike | measured factor | estimated factor | drift | |
|---|---|---|---|---|---|---|---|---|
| flac | 5 | 212 MB | 370 MB | 713 MB | 1.75 | 3.37 | -48% | **FLAGGED** |
| m4a | 2 | 212 MB | 305 MB | 1,281 MB | 1.44 | 6.05 | -76% | **FLAGGED** |
| mp3 | 1 | 212 MB | 405 MB | 684 MB | 1.91 | 3.23 | -41% | **FLAGGED** |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 30:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Null Output"), back to Perform after 20 s | 375 MB |
| 60:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Null Output"), back to Perform after 20 s | 311 MB |
| 90:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Null Output"), back to Perform after 20 s | 312 MB |
| 120:01 | Stop | 86 MB |

## Decode helper against the app window (golden check)

Before the session, every record of the crate was decoded (whole) and prepared (its first play, 126 BPM) once in a decode helper and once in the app window, at 44100 Hz, and the results compared by SHA-256 of their samples (the deck's with its span).

| record | format | decode: same | decoded | prepare: same | prepared | helper stages |
|---|---|---|---|---|---|---|
| Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | mp3 | yes | d35acd5580e6… 2 × 26,460,000 at 44100 Hz | yes | bfd1cd7f777a… 2 × 16,154,251 at 44100 Hz | decoding → stretching |
| Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | mp3 | yes | 6c50a02e47f5… 2 × 26,460,000 at 44100 Hz | yes | 83de4a593994… 2 × 16,490,250 at 44100 Hz | decoding → stretching |
| Ten Minutes M4A (M4A AAC 256, 44.1k) | m4a | yes | 32a6c8041ed3… 2 × 26,460,000 at 44100 Hz | yes | 8c8805c400c4… 2 × 16,490,250 at 44100 Hz | decoding → stretching |
| Ten Minutes FLAC 16 (FLAC 16/44.1) | flac | yes | d780446d8793… 2 × 26,460,000 at 44100 Hz | yes | 87211f887749… 2 × 16,826,251 at 44100 Hz | decoding → stretching |
| Ten Minutes FLAC 24 (FLAC 24/48) | flac | yes | 8db962a86ff2… 2 × 26,459,999 at 44100 Hz | yes | a803d06cdcf2… 2 × 16,826,250 at 44100 Hz | decoding → stretching |
| Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | ogg | yes | bfc23c326161… 2 × 26,460,000 at 44100 Hz | yes | dd48a68b89d8… 2 × 16,154,251 at 44100 Hz | decoding → stretching |
| Ten Minutes Opus (Ogg Opus 192, 48k) | ogg | yes | b98566b2f46d… 2 × 26,459,999 at 44100 Hz | yes | 89a5a91fec27… 2 × 16,490,250 at 44100 Hz | decoding → stretching |
| Ten Minutes WAV (WAV 16/44.1) | wav | yes | 6fb3321b250a… 2 × 26,460,000 at 44100 Hz | yes | 0884f457572b… 2 × 16,826,251 at 44100 Hz | decoding → stretching |
| Ten Minutes AIFF (AIFF 16/44.1) | aiff | yes | 56ad8cf20466… 2 × 26,460,000 at 44100 Hz | yes | 92e187338546… 2 × 16,490,250 at 44100 Hz | decoding → stretching |

## Notes

- No alert was shown during the session (no late deck, no record running out).
- Prepare's audition loaded during the set: 14.2 s after Prepare opened, holding 159 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 2.4 s to load "Ten Minutes M4A" while the set needed the memory."

