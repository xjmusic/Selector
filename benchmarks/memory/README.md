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

## Step 2: the audio-memory ledger (`2026-12-14-windows-step2*.md`)

Same machine, crate and 15-minute session, one run each, back to back: `-before` is `origin/main` (49eb8fc) just
before the ledger, the plain file is the ledger on the standard tier (limit 1,058 MB), `-low` the same build with
`SELECTOR_MEMORY_TIER=low` (limit 827 MB).

| renderer, private bytes | before | ledger, standard | ledger, low tier |
|---|---|---|---|
| median | 524 MB | 529 MB | 516 MB |
| 95th percentile | 857 MB | 761 MB | 759 MB |
| peak | 1,666 MB | 1,690 MB | 1,682 MB |
| time above 500 MB | 89.9% | 85.9% | 86.6% |
| steady state | 522 MB | 528 MB | 514 MB |
| highest point during a blend | 1,666 MB | 951 MB | 928 MB |

- **What changed:** no two decodes overlap any more (the engine and Prepare share one slot), and a decode through
  Chromium no longer starts during a blend or just before one, so the highest point during a blend fell from
  1,666 MB to 951 MB and the 95th percentile by about 100 MB.
- **What did not:** the peak is still Prepare's M4A audition decoded with two decks held (1,690 MB). Chromium's
  decoder needs about 1.1 GB of working memory for a 10-minute M4A on its own; the ledger cannot see it or bound
  it. That, and the median (two Float32 decks, about 390 MB), are for the later steps of #16.
- **Waits:** 3 loads waited on the standard tier (longest 14.6 s, for a transition to finish), 3 on the low tier
  (longest 6.5 s). No alert, no late deck in any run.
- **Low tier:** the ledger went over its 827 MB limit twice (a deck whose play was near, with two decks and
  Prepare's audition held), and logged it. One of the three lock-ins the probe saw found its deck still preparing.
