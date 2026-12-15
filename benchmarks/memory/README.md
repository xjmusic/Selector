# Memory benchmarks

Reports written by `pnpm verify:memory` (`scripts/verify-memory.mjs`), one file per run: `<date>-<os>.md`. Text only.
The raw samples (`--raw`) are megabytes of JSON and stay out of the repository; a report can be written again from
them with `node scripts/verify-memory.mjs --rerender <file.jsonl>` after a change to `scripts/memory-report.mjs`.

The targets and the plan are in issue #16. "MB" is 10^6 bytes. On Windows the renderer figure is private bytes; on
macOS and Linux Electron reports only the working set.

## The v0.1.1 baseline (`2026-12-15-windows.md`)

v0.1.1's engine on the 10-minute reference crate, 15 minutes with a reroll every 15 s (61 preparations), Prepare
opened once half-way with a cue output. Every target missed:

| | measured | target |
|---|---|---|
| median | 533 MB | ≤ 400 MB |
| peak | 1,698 MB | ≤ 700 MB |
| time above 500 MB | 75% | ≤ 1% |

How to read it, for whoever sizes the budget next:

- **The idle app is small.** 83 MB with the crate imported and confirmed and nothing loaded (after one forced
  collection of the page heap). During the session everything that is not audio is about 143 MB (median).
- **The steady state is two decks.** 389 MB of the 532 MB steady-state median is audio on the AudioWorklet: the
  record playing and the next one, which is put on its deck (scheduled) as soon as it is prepared. One deck of a
  10-minute record is 193–199 MB (Float32 at 48 kHz, from the Preprime Break to the end of the audio), the opener
  165–178 MB. Around a transition, three decks are held for a moment (at most 588 MB).
- **No spare was ever held.** The engine's cache of stretched records waiting off a deck (`MAX_PREPARED_ENTRIES`,
  `MAX_PREPARED_BYTES`) was empty in every one of the 17,938 samples: the upcoming record goes to its deck at once,
  and a reroll releases that deck. (A spare that lives for less than one 50 ms sample would not be seen.)
- **The peaks are Chromium's decoder.** What one preparation adds, from the floor under it to its peak (median over
  the preparations that had the decoder to themselves): M4A 1,107 MB, FLAC 553 MB, Ogg (Vorbis and Opus) 549 MB,
  MP3 542 MB, AIFF and WAV (the app's own decoder in the deck worker) 372 MB. Each figure includes the file's bytes,
  the decoded record (212–230 MB) and the stretch. A preparation took 0.8–3.9 s.
- **The worst moment is two decodes at once.** The peak, 1,698 MB, is Prepare decoding an M4A record for its
  audition while the engine decodes an MP3 for the next deck. The highest point during a blend is 1,689 MB: two
  audible decks (392 MB) and an M4A preparation.
- **The other processes count too.** The GPU process held 408 MB (median) and up to 804 MB with the window hidden;
  the whole app 1,073 MB median and 2,308 MB at its peak.
