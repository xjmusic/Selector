# Renderer memory, windows, 2026-12-17

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-17. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit f2fec22), Electron 45.7.0, built app run hidden
- **Machine:** Intel(R) Core(TM) i9-14900HX (32 threads), 64 GiB RAM, win32 10.0.26300
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** soak of 12 hours (720 minutes) at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 30 s: 1324 accepted, refused: 73 × "Reroll refused: the next record is locked in (its transition starts within 32 beats).", 2 × "Reroll refused: the next record locks in within 4 beats, too soon to load another record before it.", 3 × "Reroll refused: the next record locks in within 5 beats, too soon to load another record before it.", 5 × "Reroll refused: the next record locks in within 15 beats, too soon to load another record before it.", 6 × "Reroll refused: the next record locks in within 9 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 2 beats, too soon to load another record before it.", 5 × "Reroll refused: the next record locks in within 7 beats, too soon to load another record before it.", 3 × "Reroll refused: the next record locks in within 1 beat, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 17 beats, too soon to load another record before it.", 4 × "Reroll refused: the next record locks in within 14 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 3 beats, too soon to load another record before it.", 3 × "Reroll refused: the next record locks in within 13 beats, too soon to load another record before it.", 2 × "Reroll refused: the next record locks in within 6 beats, too soon to load another record before it.", 3 × "Reroll refused: the next record locks in within 16 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 11 beats, too soon to load another record before it.", 1 × "Reroll refused: the next record locks in within 8 beats, too soon to load another record before it."; 28 preparations caught by the 10-second samples (a preparation lasts a few seconds; most fall between two samples)
- **Cue output:** "SAMSUNG (NVIDIA High Definition Audio)"; Prepare opened once half-way
- **Sampling:** every 10000 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private bytes, 4,320 samples over 43190.0 s of session (largest gap between samples: 10058 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 211 MB | ≤ 400 MB | met |
| 95th percentile | 286 MB | | |
| peak | 453 MB at 210:04 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Whole app (every Electron process), private bytes: median 659 MB, peak 1,878 MB.

App renderer, decode helper and whole app side by side (private bytes; issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 211 MB | 286 MB | 453 MB |
| decode helper, while one was running or waiting (32.7% of samples) | 24 MB | 27 MB | 1,176 MB |
| whole app | 659 MB | 829 MB | 1,878 MB |

Helper isolation: **held**. 353 distinct helper pids over 1,415 samples, none of them the app window's (pid 36696).

| other processes | median | peak |
|---|---|---|
| Browser | 86 MB | 141 MB |
| Decoder helper | 24 MB | 1,176 MB |
| GPU | 237 MB | 530 MB |
| Utility: audio.mojom.AudioService | 12 MB | 12 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 68 MB | 68 MB |

## Steady state

Over the 4,292 samples in which nothing was being decoded or prepared: renderer 211 MB (median), of which audio on the decks 73 MB (median 1 decks; at most 146 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 136 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (64 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 318 MB |
| ledger peak (every change, since the app started) | 336 MB (within the limit) |
| loads admitted | 390 |
| loads that waited | 4 (total 21.0 s, longest 15.7 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 302 |

Lock-in: 160 of 160 upcoming records had their deck ready when they were locked in.

Audio-memory waits in the session log: 4, longest 15.7 s (**over the 10 s limit**).

After Stop the audio-memory ledger was back to 0 after 0.1 s (limit 2 s).

## Soak

12 hours (session 43200.0 s), sampled every 10 s. Growth is the least-squares slope of the per-minute medians from the end of the 60-minute warm-up to Stop (± one standard error). Target (issue #16, #2 workstream 5): the renderer grows less than 1 MB/h and peaks at most 700 MB.

| | growth after warm-up | per-minute medians | |
|---|---|---|---|
| app renderer | 1.15 ± 0.43 MB/h | 660 | **MISSED** |
| app renderer less the audio the app holds (no deck-to-deck noise) | 0.92 ± 0.07 MB/h | 660 | reported |
| decode helper (minutes with one) | 0.96 ± 0.86 MB/h | 312 | reported |
| whole app | 0.85 ± 1.01 MB/h | 660 | reported |

| hour | renderer median | renderer peak | samples |
|---|---|---|---|
| 0–1 | 200 MB | 443 MB | 360 |
| 1–2 | 205 MB | 372 MB | 360 |
| 2–3 | 206 MB | 443 MB | 360 |
| 3–4 | 207 MB | 453 MB | 360 |
| 4–5 | 208 MB | 378 MB | 360 |
| 5–6 | 209 MB | 448 MB | 360 |
| 6–7 | 210 MB | 379 MB | 360 |
| 7–8 | 211 MB | 450 MB | 360 |
| 8–9 | 211 MB | 448 MB | 360 |
| 9–10 | 212 MB | 384 MB | 360 |
| 10–11 | 214 MB | 382 MB | 360 |
| 11–12 | 214 MB | 382 MB | 360 |

Audio discontinuities: not measured by this harness (the app plays to the output device; catching a glitch live needs a loopback capture). The offline smoke checks count them on rendered audio.

## What the renderer held at its peak

At 210:04, 453 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 73 MB |
| Deck (scheduled) | Ten Minutes Vorbis (Ogg Vorbis q6, 44.1k) | 72 MB |
| Prepare audition |  | 173 MB |
| **Audio the app holds (sum of the above)** | | **318 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 135 MB |

The highest point during a blend, at 510:24: 337 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes AIFF (AIFF 16/44.1) | 67 MB |
| Deck (audible) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 72 MB |
| **Audio the app holds (sum of the above)** | | **139 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 199 MB |

## Each preparation

28 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 11:44 | Ten Minutes Vorbis | ogg | — | no | no | 189 MB | 189 MB | 196 MB | 7 MB | 0.0 s | helper | 582 MB |
| 52:14 | Ten Minutes MP3 V0 | mp3 | — | no | no | 203 MB | 195 MB | 195 MB | 0 MB | 0.0 s | helper | 587 MB |
| 61:14 | Ten Minutes MP3 320 | mp3 | — | no | no | 195 MB | 195 MB | 196 MB | 1 MB | 0.0 s | helper | 58 MB |
| 106:04 | Ten Minutes MP3 320 | mp3 | — | no | no | 205 MB | 199 MB | 199 MB | 0 MB | 0.0 s | helper | 268 MB |
| 150:54 | Ten Minutes Vorbis | ogg | — | no | no | 251 MB | 251 MB | 251 MB | 0 MB | 0.0 s | helper | 581 MB |
| 159:54 | Ten Minutes MP3 320 | mp3 | — | no | no | 205 MB | 196 MB | 196 MB | 0 MB | 0.0 s | helper | 68 MB |
| 182:24 | Ten Minutes Opus | ogg | — | no | no | 199 MB | 199 MB | 200 MB | 2 MB | 0.0 s | helper | 500 MB |
| 191:24 | Ten Minutes M4A | m4a | — | no | no | 201 MB | 192 MB | 192 MB | 0 MB | 0.0 s | helper | 1,176 MB |
| 236:14 | Ten Minutes MP3 V0 | mp3 | — | no | no | 203 MB | 201 MB | 201 MB | 0 MB | 0.0 s | helper | 586 MB |
| 249:34 | Ten Minutes Opus | ogg | — | no | no | 207 MB | 201 MB | 201 MB | 0 MB | 0.0 s | helper | 237 MB |
| 258:34 | Ten Minutes WAV | wav | — | no | no | 209 MB | 203 MB | 203 MB | 0 MB | 0.0 s | helper | 218 MB |
| 290:04 | Ten Minutes Opus | ogg | — | no | no | 209 MB | 200 MB | 200 MB | 0 MB | 0.0 s | helper | 151 MB |
| 303:24 | Ten Minutes Vorbis | ogg | — | no | no | 204 MB | 204 MB | 204 MB | 0 MB | 0.0 s | helper | 293 MB |
| 316:44 | Ten Minutes M4A | m4a | — | no | no | 208 MB | 201 MB | 201 MB | 0 MB | 0.0 s | helper | 981 MB |
| 361:34 | Ten Minutes MP3 V0 | mp3 | — | no | no | 202 MB | 202 MB | 203 MB | 1 MB | 0.0 s | helper | 586 MB |
| 374:54 | Ten Minutes MP3 320 | mp3 | — | no | no | 210 MB | 210 MB | 210 MB | 0 MB | 0.0 s | helper | 592 MB |
| 406:24 | Ten Minutes MP3 V0 | mp3 | — | no | no | 211 MB | 207 MB | 207 MB | 0 MB | 0.0 s | helper | 592 MB |
| 415:24 | Ten Minutes M4A | m4a | — | no | no | 211 MB | 204 MB | 204 MB | 0 MB | 0.0 s | helper | 1,097 MB |
| 428:44 | Ten Minutes WAV | wav | — | no | no | 211 MB | 204 MB | 204 MB | 0 MB | 0.0 s | helper | 390 MB |
| 495:54 | Ten Minutes WAV | wav | — | no | no | 211 MB | 211 MB | 212 MB | 1 MB | 0.0 s | helper | 220 MB |
| 518:24 | Ten Minutes MP3 V0 | mp3 | — | no | no | 208 MB | 204 MB | 204 MB | 0 MB | 0.0 s | helper | 594 MB |
| 585:35 | Ten Minutes FLAC 16 | flac | — | no | no | 213 MB | 207 MB | 207 MB | 0 MB | 0.0 s | helper | 536 MB |
| 607:54 | Ten Minutes Opus | ogg | — | no | no | 213 MB | 204 MB | 204 MB | 0 MB | 0.0 s | helper | 50 MB |
| 621:14 | Ten Minutes FLAC 16 | flac | — | no | no | 214 MB | 214 MB | 214 MB | 0 MB | 0.0 s | helper | 88 MB |
| 630:24 | Ten Minutes Opus | ogg | — | no | no | 382 MB | 268 MB | 268 MB | 0 MB | 0.0 s | helper | 483 MB |
| 639:24 | Ten Minutes M4A | m4a | — | no | no | 214 MB | 207 MB | 207 MB | 0 MB | 0.0 s | helper | 1,048 MB |
| 670:54 | Ten Minutes FLAC 24 | flac | — | no | no | 214 MB | 211 MB | 211 MB | 0 MB | 0.0 s | helper | 627 MB |
| 693:14 | Ten Minutes Vorbis | ogg | — | no | no | 215 MB | 205 MB | 205 MB | 0 MB | 0.0 s | helper | 69 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| flac | 3 (3) | 0 MB | 0 MB | 214 MB | — | 536 MB | 627 MB |
| m4a | 4 (4) | 0 MB | 0 MB | 207 MB | — | 1,048 MB | 1,176 MB |
| mp3 | 9 (9) | 0 MB | 1 MB | 210 MB | — | 586 MB | 594 MB |
| ogg | 9 (9) | 0 MB | 7 MB | 268 MB | — | 293 MB | 582 MB |
| wav | 3 (3) | 0 MB | 1 MB | 212 MB | — | 220 MB | 390 MB |

## Platform-decode factor

The decode helper's peak during a deck preparation over the bytes of the record decoded whole (seconds × decode rate × channels × 4 bytes), against the same ratio for the spike the helper's free-memory gate predicts on this platform (src/main/deckBuilder.ts `predictSpikeBytes`). Medians over the preparations that had the helper to themselves, and the highest of them. A drift of the median above 20% either way is flagged, not failed (issue #16, "Risk: estimates drift"). The estimate is an upper bound, so the median sits below it by design; a highest factor more than 3% above it is flagged too (a decode that needed more than the gate let it start on).

| format | preparations | decoded record | helper peak (median / highest) | predicted spike | measured factor (median / highest) | estimated factor | drift (median / highest) | |
|---|---|---|---|---|---|---|---|---|
| flac | 3 | 230 MB | 536 MB / 627 MB | 663 MB | 2.33 / 2.72 | 2.88 | -19% / -6% | within 20% |
| m4a | 4 | 230 MB | 1,048 MB / 1,176 MB | 1,231 MB | 4.55 / 5.10 | 5.34 | -15% / -4% | within 20% |
| mp3 | 9 | 230 MB | 586 MB / 594 MB | 630 MB | 2.54 / 2.58 | 2.73 | -7% / -6% | within 20% |
| ogg | 9 | 230 MB | 293 MB / 582 MB | 678 MB | 1.27 / 2.52 | 2.94 | -57% / -14% | **FLAGGED** |
| wav | 3 | 212 MB | 220 MB / 390 MB | 416 MB | 1.04 / 1.84 | 1.96 | -47% / -6% | **FLAGGED** |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 30:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 443 MB |
| 60:00 | Prepare opened on Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 371 MB |
| 90:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 372 MB |
| 120:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 443 MB |
| 150:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 375 MB |
| 180:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 372 MB |
| 210:01 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 453 MB |
| 240:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 378 MB |
| 270:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 371 MB |
| 300:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 276 MB |
| 330:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 448 MB |
| 360:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 379 MB |
| 390:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 279 MB |
| 420:00 | Prepare opened on Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 450 MB |
| 450:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 374 MB |
| 480:00 | Prepare opened on Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 378 MB |
| 510:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 448 MB |
| 540:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 374 MB |
| 570:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 384 MB |
| 600:00 | Prepare opened on Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 282 MB |
| 630:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 382 MB |
| 660:00 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 382 MB |
| 690:00 | Prepare opened on Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) (audition on the cue output "SAMSUNG (NVIDIA High Definition Audio)"), back to Perform after 20 s | 287 MB |
| 720:00 | Stop | 132 MB |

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

- The page does not prefer reduced motion.
- No alert was shown during the session (no late deck, no record running out).
- Prepare's audition loaded during the set: 4.3 s after Prepare opened, holding 173 MB.
- Audio-memory lines in the session log: 4. "engine: Prepare waited 1.8 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Prepare waited 1.8 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Prepare waited 15.7 s to load "Ten Minutes M4A" while the set needed the memory."; "engine: Prepare waited 1.6 s to load "Ten Minutes MP3 320" while the set needed the memory."

