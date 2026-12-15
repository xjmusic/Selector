# Renderer memory, linux, 2026-12-15

Measured by `pnpm verify:memory` (scripts/verify-memory.mjs) on 2026-12-15. Issue #16. "MB" is 10^6 bytes.

## Setup

- **App:** XJ Selector 0.1.1 (commit 69452a3), Electron 45.7.0, built app run hidden
- **Machine:** AMD EPYC 7763 64-Core Processor (4 threads), 16 GiB RAM, linux 7.0.0-1020-azure
- **Crate:** the 10-minute reference crate (scripts/gen-fixture.mjs --long): MP3 CBR 320, 44.1k, MP3 VBR V0, 44.1k, M4A AAC 256, 44.1k, FLAC 16/44.1, FLAC 24/48, Ogg Vorbis q6, 44.1k, Ogg Opus 192, 48k, WAV 16/44.1, AIFF 16/44.1; structure confirmed from its ground truth
- **Session:** 15 minutes at 126 BPM, master level 0 (silent; the engine runs exactly as usual); a Reroll every 15 s: 57 accepted, refused: 3 × "Reroll refused: the next record is locked in (its transition starts within 32 beats)."; 14 preparations
- **Cue output:** "Null Output"; Prepare opened once half-way
- **Sampling:** every 50 ms in the page through diagnostics.getMemory() (app.getAppMetrics() in the main process), with the engine's breakdown (engine.memorySnapshot()) taken at the same moment. The page's heap was garbage-collected once over DevTools after the import and analysis, before the idle figure; never during the session

## Result

Renderer of the app window, private memory (RssAnon), 5,786 samples over 900.8 s of session (largest gap between samples: 996 ms).

| | measured | target (#16) | |
|---|---|---|---|
| median | 176 MB | ≤ 400 MB | met |
| 95th percentile | 282 MB | | |
| peak | 403 MB at 7:38 | ≤ 700 MB | met |
| time above 500 MB | 0.0% (0.0 s) | ≤ 1.0% | met |

Before the session (library imported, records confirmed, nothing loaded): 62 MB median.
Whole app (every Electron process), private memory (RssAnon): median 349 MB, peak 1,051 MB.

App renderer, decode helper and whole app side by side (private memory (RssAnon); issue #16 step 4b moved every decode into a short-lived helper process, so its figure is reported with the renderer's):

| | median | 95th percentile | peak |
|---|---|---|---|
| app renderer | 176 MB | 282 MB | 403 MB |
| decode helper, while one was running or waiting (57.7% of samples) | 19 MB | 396 MB | 693 MB |
| whole app | 349 MB | 582 MB | 1,051 MB |

Helper isolation: **held**. 22 distinct helper pids over 3,533 samples, none of them the app window's (pid 5109).

| other processes | median | peak |
|---|---|---|
| Browser | 47 MB | 83 MB |
| Decoder helper | 19 MB | 693 MB |
| GPU | 28 MB | 28 MB |
| Utility: audio.mojom.AudioService | 12 MB | 12 MB |
| Utility: network.mojom.NetworkService | 13 MB | 13 MB |
| Utility: video_capture.mojom.VideoCaptureService | 11 MB | 11 MB |

## Steady state

Over the 5,190 samples in which nothing was being decoded or prepared: renderer 213 MB (median), of which audio on the decks 125 MB (median 2 decks; at most 133 MB), prepared deck sources waiting off the decks 0 MB (at most 0 MB), and everything else 108 MB.

## Audio-memory ledger

Standard tier, limit 405 MB (16 GiB installed). The ledger counts the audio the app holds; Chromium's decoder working memory is not in it (counted as loads through the built-in decoder).

| | during the session |
|---|---|
| most held at a sample | 306 MB |
| ledger peak (every change, since the app started) | 364 MB (within the limit) |
| loads admitted | 15 |
| loads that waited | 1 (total 4.1 s, longest 4.1 s) |
| spares and caches let go to make room | 0 |
| times over the limit | 0 |
| loads through the built-in decoder | 14 |

Lock-in: 3 of 3 upcoming records had their deck ready when they were locked in.

## What the renderer held at its peak

At 7:38, 403 MB (no blend playing; session playing; screen: prepare):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes MP3 320 (MP3 CBR 320, 44.1k) | 66 MB |
| Deck (scheduled) | Ten Minutes Opus (Ogg Opus 192, 48k) | 66 MB |
| Prepare audition |  | 159 MB |
| **Audio the app holds (sum of the above)** | | **291 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 112 MB |

Against the 62 MB the renderer held before the session, "everything else" is 50 MB above the idle app here: mostly the transient working memory of what was being decoded.

The highest point during a blend, at 13:00: 248 MB (screen: perform):

| held by | record | MB |
|---|---|---|
| Deck (audible) | Ten Minutes M4A (M4A AAC 256, 44.1k) | 66 MB |
| Deck (audible) | Ten Minutes MP3 V0 (MP3 VBR V0, 44.1k) | 67 MB |
| **Audio the app holds (sum of the above)** | | **133 MB** |
| Everything else: Chromium, V8 heap, UI, and the platform decoder's or stretcher's working memory | | 115 MB |

Against the 62 MB the renderer held before the session, "everything else" is 53 MB above the idle app here: mostly the transient working memory of what was being decoded.

## Each preparation

14 preparations ran (0 more were rerolled away while still waiting their turn). "Added" is the peak during the preparation minus the floor under it: the lowest figure from just before it started to its peak (a reroll releases the upcoming deck before its replacement is prepared, so the floor is often below "before"). "Decoded" is the size of the decoded record handed to the stretcher (— where no sample caught it).

| at | record | format | decoded | blend playing | another decode at once | before | floor | peak | added | took | where | helper peak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0:00 | Ten Minutes FLAC 24 | flac | — | no | yes | 66 MB | 66 MB | 135 MB | 70 MB | 3.0 s | helper | 522 MB |
| 0:03 | Ten Minutes FLAC 16 | flac | — | no | no | 69 MB | 69 MB | 143 MB | 74 MB | 1.9 s | helper | 507 MB |
| 2:51 | Ten Minutes MP3 320 | mp3 | — | no | no | 161 MB | 161 MB | 229 MB | 69 MB | 2.7 s | helper | 472 MB |
| 3:00 | Ten Minutes Opus | ogg | — | no | no | 230 MB | 161 MB | 229 MB | 69 MB | 4.1 s | helper | 434 MB |
| 3:15 | Ten Minutes FLAC 16 | flac | — | no | no | 229 MB | 160 MB | 232 MB | 72 MB | 2.2 s | helper | 492 MB |
| 3:30 | Ten Minutes MP3 320 | mp3 | — | no | no | 232 MB | 163 MB | 235 MB | 73 MB | 2.6 s | helper | 449 MB |
| 7:18 | Ten Minutes WAV | wav | — | no | no | 176 MB | 173 MB | 243 MB | 70 MB | 1.3 s | helper | 371 MB |
| 7:30 | Ten Minutes Opus | ogg | — | no | yes | 244 MB | 244 MB | 245 MB | 1 MB | 4.1 s | helper | 481 MB |
| 7:45 | Ten Minutes MP3 V0 | mp3 | — | no | no | 380 MB | 314 MB | 383 MB | 69 MB | 2.5 s | helper | 492 MB |
| 8:00 | Ten Minutes M4A | m4a | — | no | no | 237 MB | 168 MB | 236 MB | 69 MB | 2.2 s | helper | 693 MB |
| 11:44 | Ten Minutes Vorbis | ogg | — | no | yes | 172 MB | 172 MB | 174 MB | 2 MB | 1.0 s | helper | 288 MB |
| 11:45 | Ten Minutes MP3 V0 | mp3 | — | no | no | 173 MB | 171 MB | 241 MB | 70 MB | 2.6 s | helper | 471 MB |
| 12:00 | Ten Minutes Vorbis | ogg | — | no | no | 240 MB | 173 MB | 242 MB | 69 MB | 2.5 s | helper | 435 MB |
| 12:15 | Ten Minutes MP3 V0 | mp3 | — | no | no | 241 MB | 174 MB | 243 MB | 69 MB | 2.6 s | helper | 438 MB |

Per format, over the preparations that had the decoder to themselves (no other decode at once), and the highest peak of any:

| format | preparations (alone) | median added, alone | largest added, alone | highest peak | highest peak during a blend | decode helper: median peak | decode helper: highest peak |
|---|---|---|---|---|---|---|---|
| flac | 3 (2) | 72 MB | 74 MB | 232 MB | — | 507 MB | 522 MB |
| m4a | 1 (1) | 69 MB | 69 MB | 236 MB | — | 693 MB | 693 MB |
| mp3 | 5 (5) | 69 MB | 73 MB | 383 MB | — | 471 MB | 492 MB |
| ogg | 4 (2) | 69 MB | 69 MB | 245 MB | — | 434 MB | 481 MB |
| wav | 1 (1) | 70 MB | 70 MB | 243 MB | — | 371 MB | 371 MB |

## Other events

| at | event | renderer peak in it |
|---|---|---|
| 0:00 | Start |  |
| 7:30 | Prepare opened on Ten Minutes M4A (M4A AAC 256, 44.1k) (audition on the cue output "Null Output"), back to Perform after 20 s | 403 MB |
| 15:00 | Stop | 236 MB |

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
- Prepare's audition loaded during the set: 7.2 s after Prepare opened, holding 159 MB.
- Audio-memory lines in the session log: 1. "engine: Prepare waited 4.1 s to load "Ten Minutes M4A" while the set needed the memory."

