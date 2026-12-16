# Renderer memory, linux, 2026-12-16

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-16. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 6ce9583), Electron 45.7.0, built app run hidden
- **Machine:** AMD EPYC 9V74 80-Core Processor (4 threads), 16 GiB RAM, linux 7.0.0-1020-azure
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** soak of 5 hours (300 minutes) at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 30 s: 551 accepted, refused: 4 × "Reroll refused: the next record locks in within 1 beat, too soon to load another record before it.", 27 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 2 × "Reroll refused: the next record locks in within 10 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 13 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 6 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 17 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 14 beats, too soon to load another record before it.", 3 × "Reroll refused: the next record locks in within 16 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 8 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 12 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 5 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 15 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 7 beats, too soon to load another record before it."; 28 preparations caught by the 10-second samples (a preparation lasts a few seconds; most fall between two samples)
- **Cue output:** "Null Output"; Prepare opened once half-way
- **Sampling:** every 10000 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private memory (RssAnon), 1,800 samples over 17990.0 s of session (largest gap between samples: 10063 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 164 MB | ≤ 400 MB | met |
| 95th percentile | 232 MB | | |
| peak | 384 MB at 210:04 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Whole app (every Electron process), private memory (RssAnon): median 264 MB, peak 786 MB.

App renderer, decode helper and whole app side by side (private memory (RssAnon); issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 164 MB | 232 MB | 384 MB |
| decode helper, while one was running or waiting (33.4% of samples) | 19 MB | 20 MB | 501 MB |
| whole app | 264 MB | 368 MB | 786 MB |

Helper isolation: **held**. 165 distinct helper pids over 603 samples, none of them the app window's (pid 4265).

| other processes | median | peak |
|---|---|---|
| Browser | 46 MB | 98 MB |
| Decoder helper | 19 MB | 501 MB |
| GPU | 28 MB | 28 MB |
| Utility: audio.mojom.AudioService | 12 MB | 12 MB |
| Utility: network.mojom.NetworkService | 14 MB | 14 MB |
| Utility: video_capture.mojom.VideoCaptureService | 11 MB | 11 MB |

## Steady state

Over the 1,770 samples in which nothing was being decoded or prepared: renderer 164 MB (median), of which audio on the decks 67 MB (median 1 decks; at most 134 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 95 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (16 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 307 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 162 |
| loads that waited | 2 (total 4.2 s, longest 2.8 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 131 |

Lock-in: 67 of 67 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 2, longest 2.8 s (limit 10 s).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## Soak

5 hours (session 18000.1 s), sampled every 10 s. Growth is the least-squares slope of the per-minute medians from the end of the 30-minute warm-up to Stop (± one standard error). Target (issue #16, #2 workstream 5): the renderer grows less than 1 MB/h and peaks at most 700 MB.

| | growth after warm-up | per-minute medians | |
|---|---|---|---|
| app renderer | 1.26 ± 1.54 MB/h | 270 | **MISSED** |
| app renderer less the audio the app holds (no deck-to-deck noise) | 1.37 ± 0.36 MB/h | 270 | reported |
| decode helper (minutes with one) | -0.83 ± 1.99 MB/h | 133 | reported |
| whole app | 1.09 ± 1.88 MB/h | 270 | reported |

| hour | renderer median | renderer peak | samples |
|---|---|---|---|
| 0–1 | 158 MB | 370 MB | 360 |
| 1–2 | 162 MB | 314 MB | 360 |
| 2–3 | 163 MB | 380 MB | 360 |
| 3–4 | 165 MB | 384 MB | 360 |
| 4–5 | 165 MB | 318 MB | 360 |

Audio discontinuities: not measured by this harness (the app plays to the output device; catching a glitch live needs a loopback capture). The offline smoke checks count them on rendered audio.

## What the renderer held at its peak

At 210:04, 384 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 67 MB |
| Deck (scheduled) | Ten Minutes Opus (Ogg Opus 192, 48k) | 66 MB |
| Prepare audition |  | 159 MB |
| **Audio the app holds (sum of the above)** | | **292 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 92 MB |

The highest point during a blend, at 210:14: 384 MB (screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 67 MB |
| Deck (audible) | Ten Minutes Opus (Ogg Opus 192, 48k) | 66 MB |
| Prepare audition |  | 159 MB |
| **Audio the app holds (sum of the above)** | | **292 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 92 MB |

## Each preparation

28 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:04 | Ten Minutes FLAC 24 | flac | — | no | no | 57 MB | 57 MB | 130 MB | 73 MB | 0.0 s | helper | 183 MB |
| 2:44 | Ten Minutes MP3 V0 | mp3 | — | no | no | 139 MB | 139 MB | 140 MB | 0 MB | 0.0 s | helper | 122 MB |
| 20:54 | Ten Minutes AIFF | aiff | — | no | no | 153 MB | 153 MB | 156 MB | 3 MB | 0.0 s | helper | 349 MB |
| 34:14 | Ten Minutes FLAC 24 | flac | — | no | no | 156 MB | 156 MB | 156 MB | 1 MB | 0.0 s | helper | 501 MB |
| 47:34 | Ten Minutes FLAC 24 | flac | — | no | no | 154 MB | 154 MB | 156 MB | 2 MB | 0.0 s | helper | 309 MB |
| 48:04 | Ten Minutes Opus | ogg | — | no | no | 222 MB | 155 MB | 155 MB | 0 MB | 0.0 s | helper | 434 MB |
| 56:34 | Ten Minutes FLAC 24 | flac | — | no | no | 156 MB | 156 MB | 156 MB | 0 MB | 0.0 s | helper | 79 MB |
| 70:04 | Ten Minutes FLAC 24 | flac | — | no | no | 159 MB | 159 MB | 161 MB | 2 MB | 0.0 s | helper | 378 MB |
| 79:04 | Ten Minutes MP3 320 | mp3 | — | no | no | 157 MB | 157 MB | 158 MB | 1 MB | 0.0 s | helper | 455 MB |
| 92:24 | Ten Minutes Vorbis | ogg | — | no | no | 157 MB | 157 MB | 158 MB | 1 MB | 0.0 s | helper | 409 MB |
| 101:24 | Ten Minutes M4A | m4a | — | no | no | 157 MB | 157 MB | 157 MB | 0 MB | 0.0 s | helper | 498 MB |
| 102:04 | Ten Minutes Opus | ogg | — | no | no | 227 MB | 158 MB | 158 MB | 0 MB | 0.0 s | helper | 434 MB |
| 110:24 | Ten Minutes M4A | m4a | — | no | no | 158 MB | 158 MB | 158 MB | 1 MB | 0.0 s | helper | 32 MB |
| 132:54 | Ten Minutes Opus | ogg | — | no | no | 159 MB | 159 MB | 159 MB | 0 MB | 0.0 s | helper | 206 MB |
| 141:54 | Ten Minutes AIFF | aiff | — | no | no | 159 MB | 159 MB | 161 MB | 2 MB | 0.0 s | helper | 306 MB |
| 164:24 | Ten Minutes M4A | m4a | — | no | no | 161 MB | 160 MB | 160 MB | 0 MB | 0.0 s | helper | 451 MB |
| 173:24 | Ten Minutes Opus | ogg | — | no | no | 160 MB | 160 MB | 160 MB | 0 MB | 0.0 s | helper | 178 MB |
| 174:04 | Ten Minutes Opus | ogg | — | no | no | 230 MB | 161 MB | 161 MB | 0 MB | 0.0 s | helper | 422 MB |
| 182:24 | Ten Minutes M4A | m4a | — | no | no | 160 MB | 160 MB | 160 MB | 0 MB | 0.0 s | helper | 201 MB |
| 209:34 | Ten Minutes Opus | ogg | — | no | no | 228 MB | 160 MB | 160 MB | 0 MB | 0.0 s | helper | 409 MB |
| 218:14 | Ten Minutes MP3 V0 | mp3 | — | no | no | 163 MB | 163 MB | 163 MB | 0 MB | 0.0 s | helper | 471 MB |
| 236:14 | Ten Minutes MP3 320 | mp3 | — | no | no | 160 MB | 160 MB | 161 MB | 1 MB | 0.0 s | helper | 64 MB |
| 249:34 | Ten Minutes Vorbis | ogg | — | no | no | 160 MB | 160 MB | 160 MB | 0 MB | 0.0 s | helper | 93 MB |
| 259:04 | Ten Minutes Opus | ogg | — | no | no | 229 MB | 161 MB | 161 MB | 0 MB | 0.0 s | helper | 426 MB |
| 272:04 | Ten Minutes Vorbis | ogg | — | no | no | 162 MB | 161 MB | 161 MB | 0 MB | 0.0 s | helper | 435 MB |
| 281:04 | Ten Minutes AIFF | aiff | — | no | no | 166 MB | 164 MB | 164 MB | 0 MB | 0.0 s | helper | 330 MB |
| 290:04 | Ten Minutes FLAC 16 | flac | — | no | no | 167 MB | 161 MB | 161 MB | 0 MB | 0.0 s | helper | 23 MB |
| 290:34 | Ten Minutes Opus | ogg | — | no | no | 230 MB | 161 MB | 161 MB | 0 MB | 0.0 s | helper | 412 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| aiff | 3 (3) | 2 MB | 3 MB | 164 MB | — | 330 MB | 349 MB |
| flac | 6 (6) | 1 MB | 73 MB | 161 MB | — | 183 MB | 501 MB |
| m4a | 4 (4) | 0 MB | 1 MB | 160 MB | — | 201 MB | 498 MB |
| mp3 | 4 (4) | 0 MB | 1 MB | 163 MB | — | 122 MB | 471 MB |
| ogg | 11 (11) | 0 MB | 1 MB | 161 MB | — | 412 MB | 435 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts on this platform (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves, and the highest of them. A drift of the median above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift"). The estimate is an upper bound, so the median sits below it by design; a highest factor more than 3% above it is flagged too (a decode that needed more than the gate let it start on).

| format | preparations | decoded record | helper peak (median / highest) | predicted spike | measured factor (median / highest) | estimated factor | drift (median / highest) | |
|---|---|---|---|---|---|---|---|---|
| aiff | 3 | 212 MB | 330 MB / 349 MB | 416 MB | 1.56 / 1.65 | 1.96 | -21% / -16% | **FLAGGED** |
| flac | 6 | 212 MB | 183 MB / 501 MB | 566 MB | 0.86 / 2.36 | 2.67 | -68% / -12% | **FLAGGED** |
| m4a | 4 | 212 MB | 201 MB / 498 MB | 731 MB | 0.95 / 2.35 | 3.45 | -72% / -32% | **FLAGGED** |
| mp3 | 4 | 212 MB | 122 MB / 471 MB | 530 MB | 0.58 / 2.22 | 2.50 | -77% / -11% | **FLAGGED** |
| ogg | 11 | 212 MB | 412 MB / 435 MB | 578 MB | 1.94 / 2.06 | 2.73 | -29% / -24% | **FLAGGED** |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 30:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Null Output"), back to Perform after 20 s | 370 MB |
| 60:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Null Output"), back to Perform after 20 s | 312 MB |
| 90:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Null Output"), back to Perform after 20 s | 314 MB |
| 120:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Null Output"), back to Perform after 20 s | 380 MB |
| 150:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Null Output"), back to Perform after 20 s | 316 MB |
| 180:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Null Output"), back to Perform after 20 s | 317 MB |
| 210:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Null Output"), back to Perform after 20 s | 384 MB |
| 240:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Null Output"), back to Perform after 20 s | 318 MB |
| 270:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Null Output"), back to Perform after 20 s | 318 MB |
| 300:00 | Stop | 88 MB |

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

- The page does not prefer reduced motion.
- No alert was shown during the session (no late deck, no record running out).
- Prepare's audition loaded during the set: 14.1 s after Prepare opened, holding 159 MB.
- Audio-memory lines in the session log: 2. "engine: Prepare waited 1.3 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Prepare waited 2.8 s to load "Ten Minutes M4A" while the set needed the memory."

