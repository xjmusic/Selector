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

## Step 3: decks hold only the playable window (`2026-12-15-windows-step3-*.md`)

A deck now holds a record from just before its start to `LATE_RUNWAY_BEATS` (128) past its planned mix-out, when a
Drop is labelled after the Postprime Break, instead of to the end of the audio. The reference crate has such a Drop
at 6:45, so each deck ends about 7:47 instead of 10:00. Same machine, same 15-minute session, both runs on the same
day: `-before` is main (commit 49eb8fc), `-after` is the change.

| | before (main) | after | |
|---|---|---|---|
| median | 532 MB | 440 MB | −92 MB, still above 400 |
| 95th percentile | 850 MB | 660 MB | |
| peak | 2,058 MB | 1,798 MB | both: Prepare's audition decoding during a preparation (not this step's) |
| time above 500 MB | 86.5% | 25.1% | |
| steady state | 522 MB, decks 378 MB | 439 MB, decks 281 MB | one 10-minute deck 181–199 → 132–147 MB |
| AIFF / WAV preparation, median added | 388 / 382 MB | 296 / 328 MB | the deck worker frees the decoded record outside the window before stretching |
| FLAC / MP3 / Ogg / M4A, median added | 562 / 542 / 514 / 1,125 MB | 554 / 540 / 520 / — | Chromium's decoder dominates; unchanged (one M4A ran, with another decode) |

How to read it:

- **The steady-state saving is real but specific to this crate.** It comes from the labelled Drop after the
  Postprime Break plus a long outro. A record without such a Drop, or with less than 128 beats of audio after it,
  is prepared exactly as before; on many real crates the saving is therefore small or zero (as #16 predicted).
- **The peaks are not comparable run to run.** Which formats are prepared during a blend or alongside Prepare's
  audition is random (rerolls), and the peak is always a platform decode. The step-1 baseline had 1,698 MB; this
  morning's main run 2,058 MB. Steps 2, 4 and 5 are what bound the peak.
- **A first attempt freed the cut-away record with `ArrayBuffer.prototype.transfer(0)` inside the worker.** That
  frees at once in Node but not in the built app: AIFF/WAV preparations added 465 / 461 MB (median) in that run,
  more than before. The worker now hands those buffers to the page's buffer bin (`discard.ts`) instead.

## Step 4: windowed WAV/AIFF decode via range reads (`2026-12-15-windows-step4-*.md`)

A WAV or AIFF deck no longer reads or decodes the whole file. The deck worker reads the header with one ranged
request to the media protocol (`selector-media://`, HTTP `Range`), then only the bytes of the window step 3 defined
(from a quarter beat before the play's start to a beat after its window end), and decodes them piece by piece into
arrays the size of the window. The window is exactly the span the stretcher would have cut from the whole record, so
the worker copies nothing more before the stretch. Same machine, same 15-minute session, back to back: `-before` is
main (de4c961, steps 1–3), `-after` is the change.

| | before (main) | after | |
|---|---|---|---|
| median | 428 MB | 425 MB | WAV/AIFF are 2 of the crate's 9 records, so the session moves little |
| 95th percentile | 650 MB | 635 MB | |
| peak | 1,649 MB | 1,598 MB | both: Prepare's audition decode (Chromium) during a preparation, not this step's |
| time above 500 MB | 11.7% | 12.8% | run-to-run noise: which formats the rerolls pick is random |
| steady state | 424 MB, decks 278 MB | 425 MB, decks 278 MB | unchanged, as expected (Int16 decks are step 6) |
| highest point during a blend | 858 MB (an AIFF preparation) | 755 MB (an AIFF preparation) | |
| WAV/AIFF decoded for the stretcher | 212 MB (the whole record) | 133–134 MB (the window) | |
| WAV/AIFF preparation added, no blend and no other decode | 294–404 MB (median 322, n = 9) | 161–176 MB (n = 5) | about half |
| WAV/AIFF preparation added, during a blend | 355 / 420 MB (n = 2) | 306–326 MB (n = 3) | |
| FLAC / MP3 / Ogg / M4A median added | 525 / 540 / 530 / 1,128 MB | 558 / 541 / 520 / — | Chromium's decoder; step 5 |

How to read it:

- **What a WAV or AIFF preparation holds** is now the decoded window (Float32 at the file's rate, about 133 MB for
  the crate's 6.25-minute window) plus the stretcher's mono mix and output, never the file (106 MB) or the whole
  decoded record (212 MB). Its peak, 562–596 MB with two decks held when no blend plays and nothing else decodes, was 577–712 MB. (One AIFF preparation of the after run, at 7:30, overlapped Prepare's audition decode (Chromium) and peaked at 1,044 MB: the audition is step 8's.)
- **The preparations during a blend add more** (306–326 MB) than those outside one (161–176 MB), in both runs. The
  floor under them is the highest, with both blend decks held, so less of what the preparation allocates lands
  in memory the renderer had already freed back to the system; not investigated further here.
- **No fallback ran:** every WAV and AIFF preparation took the windowed path (the session log would say "reads the
  whole file" otherwise). The worker's own ranged fetch of `selector-media://` is also checked sample for sample
  against the whole decode in `pnpm smoke` (demo-records, `windowed-pcm`).
- **The ledger now reserves the window, not the whole record**, for every format: `estimatePreparationBytes` takes
  the span's end (step 3) and, for WAV/AIFF, counts the decoded window alone. Its limits (827 / 1,058 MB) are not
  re-derived in this step: their P is the reference record's worst preparation, which is still a platform decode
  until step 5.

## Step 5a: streaming MP3 decode with WebCodecs (`2026-12-15-windows-step5a-*.md`)

MP3 records are now demuxed in-house (`src/dsp/demux/mp3.ts`) and decoded by WebCodecs `AudioDecoder` in the deck
worker. Only the part of the record the deck can play is decoded (from just before its start to its window end),
as Float32 at the file's own rate. Every other compressed format still goes through Chromium's `decodeAudioData`.
Same machine, crate and 15-minute session, both runs one after the other: `-before` is main (de4c961), `-after`
is the change. Both runs predate step 4 (windowed WAV/AIFF), which was merged into this branch afterwards; the
MP3 figures are unaffected by it, the WAV/AIFF ones are step 4's above.

| | before (main) | after | |
|---|---|---|---|
| median | 419 MB | 422 MB | unchanged: the decks are the same size |
| 95th percentile | 645 MB | 639 MB | |
| peak | 1,571 MB | 1,567 MB | both are Prepare's audition decoding the M4A record with two decks held (not MP3) |
| time above 500 MB | 10.4% | 13.9% | which formats come up when is random (rerolls) |
| steady state | 418 MB, decks 278 MB | 420 MB, decks 273 MB | |
| **MP3 preparation, median added** | **540 MB** (15) | **262 MB** (18) | largest 553 → 286 MB |
| MP3 preparation, highest renderer peak | 908 MB | 776 MB (709 MB during a blend) | |
| MP3 preparation, time | 2.1–4.6 s | 1.3–2.6 s | |
| decoded record handed to the stretcher | 230 MB (whole, 48 kHz) | 131–133 MB (window, 44.1 kHz) | |
| loads through Chromium's decoder | 42 | 29 | MP3 is no longer one |

How to read it:

- **This step removes Chromium's decoder from the MP3 path only**, so the session-wide figures barely move: the
  peak is still a platform decode (Prepare's M4A audition, 1.1 GB of Chromium working memory) and the median is
  still two Float32 decks. FLAC, Ogg and M4A follow in the next PRs of step 5; Int16 decks (step 6) move the median.
- **MP3 preparations now run during blends.** A streaming decode is not a platform decode, so the ledger no longer
  holds it back for a blend; three did, with peaks of 685–709 MB.
- **The timeline is Chromium's, to the sample.** `pnpm verify:decode` decodes 14 files both ways (CBR, VBR, LAME
  and no-LAME Xing headers, no header, MPEG-2 and 2.5, ID3v2 with cover art, ID3v1, a truncated download, and the
  crate's two ten-minute MP3s): same length, 0 samples of offset, 0.00000 dB, every sample identical, and every
  window identical to the same frames of the whole decode.
