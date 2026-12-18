# Memory benchmarks

Reports written by `pnpm verify:memory` (`scripts/verify-memory.mjs`), one file per run: `<date>-<os>.md`. Text only.
The raw samples (`--raw`) are megabytes of JSON and stay out of the repository; a report can be written again from
them with `node scripts/verify-memory.mjs --rerender <file.jsonl>` after a change to `scripts/memory-report.mjs`.

The targets and the plan are in issue #16. "MB" is 10^6 bytes. On Windows the renderer figure is private bytes. On
Linux it is the resident memory the process alone owns (`RssAnon` from `/proc/<pid>/status`, read by the main process
since step 9; earlier Linux reports show the working set, which also counts about 100 MB of shared library pages per
process). On macOS Electron reports only the working set, so the same targets are stricter there.

## Nightly (`.github/workflows/nightly-memory.yml`)

Every night, and on demand (Actions → Nightly memory → Run workflow, with an optional session length), the same
15-minute run three times on `windows-latest`, `macos-latest` and `ubuntu-latest`, with the crate generated in the
job. Since #16 step 10b the median is gated over the three runs (`scripts/memory-gate.mjs`): the peak of the three
runs' renderer medians must be at most 400 MB + a fixed 10% tolerance (440 MB), as #16's test plan asks. Each run
(`verify-memory.mjs --gate --median-over-runs`) is still gated on its own renderer peak and time above 500 MB, on every
lock-in finding the next deck ready, and on no audio-memory wait in the session log over 10 s (#16 C7/C8). The job
also fails when the self-checks fail without an audio device (`SELECTOR_SMOKE_NO_AUDIO=1`: their memory tripwire, the
decode helper's process isolation, the audio null and SNR gates, `codec-support`), or when the deck worklet's p99 per
render quantum is over 25% of the quantum (`bench-worklet.mjs`). The decode helper's and the whole app's figures are
on the run's summary page next to the renderer's, reported, never gated. Each leg uploads its reports as the
artifact `memory-<os>`. The reports of run 49631583308 on main (69452a3) are committed as
`2026-12-15-{windows,macos,linux}-nightly.md`, as the job wrote them (one run per runner, before step 10b).

**The platform-decode factor** (since step 10b, every report and summary): the decode helper's peak during a deck
preparation that had the helper to itself, over the bytes of the record decoded whole (seconds × decode rate ×
channels × 4), per format, against the same ratio for the spike the helper's free-memory gate predicts
(`predictSpikeBytes`, src/main/deckBuilder.ts; copied in memory-report.mjs and checked against it by a unit test).
A drift above 20% either way is flagged, not failed (#16, "Risk: estimates drift"). Since step 4b this is the only
estimate of Chromium's decoder memory the app makes: the renderer's ledger (`estimatePreparationBytes`) holds the
app's own buffers and no longer models the platform decoder, which runs in the helper. Since step 10e the estimate
is per platform, each run is judged against the estimate of the platform it ran on, and the report shows the highest
factor beside the median: the estimate is an upper bound, so a single preparation more than 3% over it is flagged too.

### The spike estimate, re-derived (step 10e)

`predictSpikeBytes` is what the helper's free-memory gate waits for before a decode starts: an empty helper (60 MB),
a per-format, per-platform figure per minute of audio, and the file (read whole first). Step 10b's drift flag showed
the old single table (M4A 120 MB/min, WAV/AIFF 35, the rest 60) too low by 22–39% for MP3, FLAC and Ogg on the 7 GB
macOS runner, the kind of machine the gate is there for, and 25–51% too high on Windows and Linux. Step 10e derived
it again from every measurement there is since decks became Int16 (step 6b), because the helper's job has not changed
since: the raw samples of 17 local Windows runs (i9-14900HX, 64 GiB; steps 6b to 10b) and of the nightly job on the hosted runners: run 49631583308 on main, the step 9 branch runs 49588039016 and 49597554564, the step 10b runs 49653911253 (three per runner) and 49644312500 (macOS, three 5-minute runs), and the 10a + 10b run 49677876503 (three per runner) — 584 preparations in all. Run 49677876503 finished after the values were chosen: all of its 92 preparations are below them, so it doubles as an out-of-sample check. A preparation counts only when it ran in the helper with no other decode beside it (an
audition or analysis decode would add its own memory). Every record is ten minutes long.

| format | OS | preparations | helper peak, median / highest (MB) | factor, median / highest | old estimate (factor) | needed per minute at +3% | chosen (MB/min) | new estimate (factor) | median / highest vs new |
|---|---|---|---|---|---|---|---|---|---|
| M4A | macOS | 16 | 1463 / 1483 | 6.35 / 6.44 | 5.55 | 144.8 | **145** | 6.64 | −4% / −3% |
| M4A | Windows | 46 | 1185 / 1190 | 5.14 / 5.60 | 5.56 | 114.5 | **115** | 5.34 | −4% / −3% |
| M4A | Linux | 13 | 664 / 695 | 3.14 / 3.28 | 6.05 | 63.5 | **65** | 3.45 | −9% / −5% |
| FLAC | macOS | 24 | 923 / 1044 | 4.00 / 4.53 | 3.10 | 96.0 | **100** | 4.84 | −17% / −6% |
| FLAC | Windows | 94 | 619 / 646 | 2.69 / 3.05 | 3.11 | 55.0 | **55** | 2.89 | −7% / −3% |
| FLAC | Linux | 20 | 506 / 526 | 2.39 / 2.48 | 3.38 | 42.6 | **45** | 2.67 | −11% / −7% |
| MP3 | macOS | 28 | 870 / 952 | 3.77 / 4.13 | 2.97 | 90.1 | **95** | 4.49 | −16% / −8% |
| MP3 | Windows | 68 | 586 / 596 | 2.56 / 2.70 | 2.97 | 53.0 | **55** | 2.75 | −7% / −6% |
| MP3 | Linux | 25 | 472 / 504 | 2.23 / 2.38 | 3.23 | 43.5 | **45** | 2.52 | −12% / −6% |
| Ogg | macOS | 21 | 861 / 988 | 3.74 / 4.29 | 2.94 | 94.4 | **95** | 4.46 | −16% / −3% |
| Ogg | Windows | 86 | 587 / 615 | 2.64 / 2.91 | 2.94 | 56.0 | **60** | 2.94 | −10% / −9% |
| Ogg | Linux | 20 | 503 / 540 | 2.37 / 2.55 | 3.18 | 48.2 | **50** | 2.71 | −12% / −6% |
| WAV/AIFF | macOS | 23 | 369 / 475 | 1.75 / 2.24 | 2.44 | 32.3 | **35** | 2.44 | −28% / −8% |
| WAV/AIFF | Windows | 80 | 294 / 391 | 1.39 / 1.85 | 2.44 | 23.7 | **25** | 1.96 | −29% / −6% |
| WAV/AIFF | Linux | 19 | 264 / 373 | 1.25 / 1.76 | 2.44 | 21.9 | **25** | 1.96 | −37% / −10% |

The factor is the helper's peak over the bytes of the record decoded whole (Windows CI and every Linux and WAV/AIFF
decode at 44.1 kHz: 212 MB; local Windows and macOS at 48 kHz: 230 MB). "Needed" is the per-minute figure that puts
the estimate 3% above the highest peak; the chosen value is the next multiple of 5 MB/min. The last column is the
measured median and the highest single preparation against the new estimate: no preparation is above it, the
highest is 3–10% below it, the typical one 4–17% below it (WAV/AIFF: 28–37%).

Why per platform: one file needs up to twice as much on one system as on another (M4A: 695 MB on Linux, 1,190 MB on
Windows, 1,483 MB on macOS). The decoders differ, and so do the figures: Windows counts private bytes (committed
memory), macOS the private footprint, Linux the resident anonymous memory. Each is the memory that platform's free
memory is spent from, so each platform gets its own row. A platform never measured (FreeBSD, …) takes the highest
row value of any platform; a record whose format is unknown, its platform's M4A value.

What the figures do not settle:

- **WAV and AIFF** are read in windows by the app's own decoder (step 4), so their peak follows the play's window,
  which the facts the gate sees (format, size, duration) do not carry. The value covers the longest window measured;
  the typical preparation is 28–37% below it, so their median drift stays flagged at about −30% on every OS. That is
  the cost of an upper bound, not drift.
- **Missed peaks on the Windows runner.** Some Windows CI preparations measured about 450 MB where the same record
  measured about 615 MB in the other runs (M4A 813–872 against 1,181–1,186). Every one of those had a gap of about
  940 ms between samples while decoding (the page that samples stalls on the runner), against 50–170 ms in the
  others: the decoder's peak fell between two samples. Those runs show −22% to −34% median drift; their highest
  preparations are within 10% of the estimate.
- **One measurement left out:** an AIFF preparation on macOS (run 49644312500, 5-minute run 3) read
  1,047 MB because the M4A helper before it had not exited when the AIFF job began, and the harness adds up every
  helper process alive. The AIFF's own helper peaked at 488 MB in that window.
- **Analysis decodes** (Float32, at import) are not in any session's samples; they decode the same file through the
  same decoder, so the same estimate is used. Prepare's audition decodes (Int16) were in the samples and peaked at
  the same figures as the deck preparations (M4A 1,463 MB macOS, 1,189 Windows, 683 Linux).
- **The 8 GB laptop and other hardware** were not measured: the figures are three hosted runner types and one
  Windows workstation. The nightly flag (median beyond ±20%, or any preparation over the estimate) is the tripwire
  for a machine or a Chromium update that needs more.

The table is kept in `src/main/deckBuilder.ts` (`SPIKE_MB_PER_MINUTE`, with the same table in its comment) and copied
in `scripts/memory-report.mjs`; unit tests check the copy on every platform and that the estimate stays at least 3%
above each platform's highest measured peak per format and at most 15% above it.

**On CI** (`nightly-memory.yml` dispatched on the step 10e branch, run 49687938381, 3 × 15 minutes per runner): no
preparation needed more than its estimate on any OS, and every "highest" drift was −3% or lower. Every median was
within 20%, except WAV/AIFF (−17% to −37%, as above) and one Linux Ogg run (−37%; its samples were ~950 ms apart
while decoding). Lock-ins were 9 of 9 on every runner, and the gate log shows no launch held for memory during any
session. The renderer gates passed on Windows and Linux. On macOS one run of three was over on time above 500 MB
(2.2%): 8:02–8:10 after Prepare had closed, and 13:11–13:39 in a blend, with no decode running at either time.

## Soak (`.github/workflows/soak.yml`, `verify-memory.mjs --soak`)

`node scripts/verify-memory.mjs --soak [--hours 12] [--warmup-minutes 60] [--gate]` plays one long set (a Reroll every
30 s, Prepare opened for 20 s every 30 minutes where there is a cue output), sampled every 10 s, and reports the
growth in MB/h after the warm-up (the least-squares slope of the per-minute medians, ± one standard error) for the
renderer, for the renderer less the audio the app holds (deck-to-deck noise removed; a leak stays), the decode helper
and the whole app; the renderer's median and peak per hour; and whether the audio-memory ledger is back to 0 within
2 s of Stop. Pass: growth below 1 MB/h and peak at most 700 MB, besides every target and gate of a normal run.
Audio discontinuities are not measured live (that needs a loopback capture). The workflow runs weekly and by hand on
the three hosted runners for 5 hours, the longest that fits their 6-hour job limit; over four hours after the
warm-up, the slope's uncertainty on a noisy runner is close to the 1 MB/h limit, so the 12-hour figure #16 asks
for has to come from a bench machine.

**First soaks** (`2026-12-15-windows-soak-75min.md`; 75 minutes with a 15-minute warm-up, to try the mode out): the
renderer's peak (447 MB), its lock-ins (16 of 16) and the ledger after Stop (0 after 0.1 s) passed, and growth did
not. The renderer grew 22 ± 16 MB/h here. Less the audio the app holds it grew 25 ± 1 MB/h, almost in a straight
line from the first five minutes (129 MB) to the last (161 MB), while the decks stayed at 67-73 MB. Hosted runners
measured the same pattern in the same 75-minute run: Linux 18 ± 15 MB/h (less the audio 22 ± 1 MB/h), Windows
1 ± 15 MB/h (less the audio 6 ± 2 MB/h). Growth that steady is not a warm-up. Whether it is the V8 heap waiting for a
major collection or memory the app never gives back has not been looked into; a heap snapshot comparison over an
hour is the next step.

**Step 10d: the cause, and the fix** (`2026-12-16-windows-step10d-soak-{before,frameloop,after}.md`; 2.5 hours with a
30-minute warm-up, this machine, the hidden window as every soak runs it):

| | before (b3bf65c) | frame loop stopped only (725a434) | after (90ae4c4) |
|---|---|---|---|
| renderer less the audio the app holds | 17.31 ± 0.43 MB/h | 16.39 ± 0.40 MB/h | **2.21 ± 0.39 MB/h** |
| renderer | 15.08 ± 5.73 MB/h (missed) | 12.32 ± 5.65 MB/h (missed) | -0.32 ± 5.70 MB/h (met) |
| decode helper | 9.20 ± 6.78 MB/h | 0.31 ± 0.24 MB/h | 0.10 ± 0.28 MB/h |
| whole app | 65.75 ± 14.41 MB/h | -6.97 ± 13.12 MB/h | -41.32 ± 12.71 MB/h |
| renderer peak | 482 MB | 482 MB | 447 MB |
| renderer median, hour 1 / 2 / 3 | 213 / 231 / 241 MB | 209 / 226 / 234 MB | 193 / 198 / 198 MB |
| ledger back to 0 after Stop | 0.1 s | 0.1 s | 0.1 s |

The three ran at the same time on the same machine, with the same harness (which presses Shift at the start, see
below). The "before" figure is lower than the 25 ± 1 MB/h of the first soak because that soak had no input (below).

How it was found (`--diagnose`, `scripts/memory-diagnose.mjs`, `scripts/heap-diff.mjs`): the JavaScript heap was
flat (9-10 MB), so the growth was native. Chromium's own memory dumps of the renderer, every minute and after a full
collection every five, put it in two places: the Oilpan heap (`blink_gc`, 7-13 MB/h, most of it committed pages
that held little: 3.5 MB of live objects in 17 MB) and `malloc` (6-9 MB/h). Oilpan's per-type counts named the
objects: `blink::AnimationFrameTimingInfo`, about 3,500 more an hour, held by `PaintTiming`'s presentation
callbacks. Every frame Chromium renders keeps its timing record until the frame's presentation time comes back from
the compositor. The soak's window is hidden, and with `backgroundThrottling: false` (the set's clock must not be
throttled) the page is still told it is visible, so it went on rendering frames that are never presented, and every
record waited for ever. A real window that a DJ hides or minimises during a set does the same.

The fix: while the app window is hidden or minimised (the main process says so, `src/main/windowShown.ts`, the
`window-shown` event and `app.isWindowShown()`), nothing is rendered. The Perform screen's animation-frame loop stops
(`perform/frame.ts`), and the app's root skips its rendering (`content-visibility: hidden`, `App.tsx`,
`state/windowShown.ts`), so React's updates no longer produce frames. The app keeps running; only drawing stops, and
the first frame after the window comes back draws everything at once. Stopping the frame loop alone was not enough
(the middle column): React's updates still rendered about one frame a second. With both, the record count stopped
(2,196 to 2,198 over 8 minutes, where it had grown by 590 in 10), the Oilpan heap after a collection grew about
3.5 MB/h instead of 7-13, and `malloc` 3 ± 2 MB/h instead of 6-9 (45 minutes with dumps). The GPU process gave memory back as well (the
whole app's figure), as nothing was composited for the hidden window.

A harness artefact, fixed in the harness: Chromium records text paints for the Largest Contentful Paint until the
first input, and a hidden window's records are never presented either, so a soak with no input grew by some
6,700 `TextRecord`s in 15 minutes. `verify-memory.mjs` now presses Shift at the start of the set, as a DJ's first
click would (`--no-input` leaves it out).

What is left: 2.21 ± 0.39 MB/h, above the 1 MB/h target. Over 45 minutes with dumps the rest was the Oilpan heap
(about 3.5 MB/h, not yet attributed) and the renderer's share of GPU transfer buffers and shared memory, which grows
in steps (4 to 20 MB) and in earlier runs also came back down. A shown window, which presents its frames, was not
soaked: the desktop was in use, and a minimised window (`--window minimized`) was not soaked for long either.

On the hosted runners, with the fix (soak.yml run 49709285256 at 90ae4c4: 3 hours, 30-minute warm-up), the
renderer less the audio the app holds grew 1.91 ± 0.19 MB/h on Linux (21.8 ± 1.2 in step 10b's 75-minute run),
10.93 ± 0.27 MB/h on Windows (6.1 ± 2.0) and 16.29 ± 0.26 MB/h on macOS (not measured before). Every runner missed
the 1 MB/h gate and passed peak, lock-ins and the ledger. Linux behaves like this machine; the Windows and macOS
runners (no GPU, software compositing) grow by something step 10d did not find, and have not been diagnosed.

**Step 10f: the runners' growth was reduced motion** (`2026-12-16-*-step10f-*.md`). The hosted macOS and Windows
runners' systems prefer reduced motion, and base.css answered that with `transition-duration: 1ms !important` on
every element. That does not switch transitions off, it starts one: `transition-property` defaults to `all`, so every
style change of every element (React updating the Perform screen's candidate table, a few times a second) started a
1 ms transition. Behind the hidden window's `content-visibility: hidden` (step 10d) none of them ever finished: each
`CSSTransition` kept its `KeyframeEffect`, its interpolated values and the detached elements React had replaced, and
kept asking for a frame at every vsync. Evidence:

- **Traces of the hidden window** (`--diagnose --trace-at`, 10 s): 48-64 main frames a second on the macOS and
  Windows runners (`AnimationTimeline::serviceAnimations`, `AnimationHost::TickAnimations`, no animation-frame
  callback), none on the Linux runner. `--diagnose` now also lists `document.getAnimations()` every minute: on the
  Windows runner, `background-color` and `box-shadow` transitions on `td.pf-cand-name` and `td.pf-score` cells, always
  running, and `matchMedia('(prefers-reduced-motion: reduce)')` true.
- **Oilpan's live objects per type** (memory-infra dumps after a full collection, 30 → 120 minutes, soak.yml run
  49743181459 on the unchanged app): Windows +835 `CSSTransition`, +835 `KeyframeEffect`, +641 `ElementAnimations`,
  +10,718 `InterpolableColor`, +2,181 `HTMLSpanElement`, +1,953 `Text`; macOS the same (+918 `CSSTransition`,
  +12,470 `InterpolableColor`). Linux: none of these. `blink_gc` grew 10.1 MB/h on both, 1.3 MB/h on Linux; renderer
  less the app's audio 13.50 ± 0.61 (Windows), 9.48 ± 0.53 (macOS), 1.87 ± 0.44 MB/h (Linux) in that 2-hour run.
- **Reproduced on this machine** by emulating the preference (`verify-memory --reduced-motion`, DevTools media
  emulation): origin/main 45726e2 grew 15.39 ± 1.09 MB/h less the audio (1.5 h, `...-soak-before-reduced-motion.md`)
  where it grows 2.2 without it; a 10 s trace showed 30 main frames a second before the fix and none after it.

The fix (`src/renderer/src/styles/base.css`): under reduced motion, `transition: none` and `animation-duration: 0s`
with one iteration, so nothing transitions or animates at all. After it, on the runners (soak.yml run 49764823873,
2 hours with `--diagnose`, which forces collections and takes snapshots): Oilpan's `CSSTransition` and friends no
longer grow; renderer less the app's audio 2.02 ± 2.51 (macOS) and 0.84 ± 1.98 MB/h (Linux).

Three more things rendered frames into the hidden window and are fixed too:

- **The tutorial's coach mark measured itself every other frame** (`onboarding/anchorWatch.ts`). After each
  measurement it re-observed its targets, and a ResizeObserver answers every `observe()` with a notification at the
  next frame: one forced layout and one rendered frame every two frames, for as long as a coach mark was up, in a shown
  window as well. It now observes only when the targets change, and measures nothing while the window cannot be seen.
- **The welcome's picture animates with SMIL**, which `content-visibility: hidden` does not stop: its clock is now
  paused while the window cannot be seen (`onboarding/FlowDiagram.tsx`). The harness also left the first-launch
  welcome open over every set (a modal a DJ has to close first); `verify-memory` now presses Skip (`--keep-welcome`
  keeps the old behaviour). A harness artefact, fixed in the harness.
- **Prepare's canvases** followed `document.hidden`, which stays false in a hidden window; they now follow the same
  `canBeSeen()` as the Perform frame loop (`prepare/workbench.ts`).

Prepare also closed its audio context in the same breath as telling its worklet to hand the record back, so the
answer never came and the record (173 MB) stayed in the closed context's worklet scope until a collection. It now
closes the context after the answer (or 1 s). Whether this was the macOS nightly's post-Prepare step (below) is not
established: that step was already gone on this branch before this change (nightly run 49745629858).

**The macOS nightly's medians (254, 297, 329 MB in run 49687938381) did not rise run over run.** In run order they
were 297, 254 and 329; each run started from the same idle renderer (94 MB), so nothing carried over between launches
(the user-data folder is new for every run; the runner's memory is now logged before each run,
`runner-memory-run<n>.txt`). What differed was the renderer's "everything but audio" after Prepare's audition closed at
7:50: +50, -20 and +140 MB, held to the end of the run (run 3: 387 MB at Stop), on macOS only (Linux: no step;
Windows: Prepare not opened). On this branch it is gone: medians 201, 199, 201 MB, "everything but audio" 118-135 MB
through each run, peaks 443-451 MB and 0.0% above 500 MB in all three runs (nightly run 49745629858, before the
reduced-motion fix; 205, 201, 201 MB and 0.0% in run 49764828303 with it). The step was most likely paint and
compositor memory of the Prepare screen rendered into the hidden window at 50-60 frames a second (it held no audio:
the ledger was back to 0); that was not proven by a dump, because the branch's first macOS dumps no longer showed it.

What is left on this machine: 2.77 ± 0.30 MB/h less the app's audio (2.5 h, `2026-12-16-windows-step10f-soak-after.md`)
and 2.94 ± 0.29 MB/h with reduced motion emulated; the renderer itself -0.19 ± 5.49 and 0.05 ± 5.53 MB/h (met). Both are
above the 1 MB/h target, and about what step 10d left (2.21 ± 0.39), so none of the step 10f fixes touched it. Over an
hour with dumps after a collection (`--diagnose`, 30 → 90 minutes) it was `malloc` (+3 to +6 MB/h, Chromium's
PartitionAlloc-backed malloc, not attributable by type from the dumps), the renderer's shared memory (+3.5 MB/h, a GPU
transfer buffer that appears in one step) and a 4 MB canvas resource that appeared once (Prepare's, every 30 minutes on
this machine); Oilpan grew little (+0.8 MB/h, its types: `ComputedStyle`, layout objects, up to 1,000 retained
`ConsoleMessage`s of the DevTools connection). It is not the harness's own polling: with the driver looking every 10 s
instead of every second (`--poll 10000`, 1.5 h) it was 4.74 ± 0.86 MB/h. On the Linux runner the same residual is
malloc +1.9 and Oilpan +0.8 MB/h. It is measured, not removed.

**The proof soak on the runners** (soak.yml run 49764819175 at 6ce9583, 5 hours, 30-minute warm-up, `--gate`;
`2026-12-16-<os>-step10f-soak-{before,after}-ci.md`; "before" is the 2-hour diagnosed run 49743181459 on the unchanged
app, step 10d's 3-hour run 49709285256 in brackets):

| | Windows | macOS | Linux |
|---|---|---|---|
| renderer less the app's audio, MB/h | **0.77 ± 0.07** (13.50 ± 0.61; 10.93 ± 0.27) | **1.75 ± 0.50** (9.48 ± 0.53; 16.29 ± 0.26) | **1.37 ± 0.36** (1.87 ± 0.44; 1.91 ± 0.19) |
| renderer, MB/h | 1.69 ± 1.48 | 1.02 ± 1.60 | 1.26 ± 1.54 |
| renderer median / peak | 194 / 266 MB | 212 / 457 MB | 164 / 384 MB |
| time above 500 MB | 0.0% | 0.0% | 0.0% |
| lock-ins ready | 67 of 67 | 66 of 66 | 67 of 67 |
| ledger back to 0 after Stop | 0.1 s | 0.1 s | 0.1 s |
| gate | missed (growth 1.69) | missed (growth 1.02) | missed (growth 1.26) |

Every runner now grows less than 2 MB/h, where Windows and macOS grew 11 and 16. Windows is under the 1 MB/h target
less the app's audio. The gate is on the renderer's own slope, which is within one standard error of zero on all three
(and of the 1 MB/h limit): over four hours of a hosted runner its noise (± 1.5 MB/h) is larger than the limit, as the
soak section above says, so the gate cannot pass reliably on a runner even with no growth at all. It was not relaxed.
macOS and Linux still grow 1.75 and 1.37 MB/h less the app's audio: the same residual as this machine's (above),
not removed.

The 15-minute runs before and after (`2026-12-16-windows-step10d-{before,after}.md`, origin/main 5909436 against
90ae4c4, run at the same time): median 220 against 191 MB, 95th percentile 328 against 268 MB, peak 464 against
446 MB, 0% above 500 MB in both, steady state 259 against 191 MB (everything but audio 139 against 122 MB), GPU
process median 412 against 175 MB, whole app median 783 against 590 MB. Per format, median added by a preparation
alone (before / after): AIFF 72 / 75 MB, FLAC 86 / 164 MB (4 against 1 preparations), MP3 2 / 80 MB, Ogg 0 / 82 MB,
WAV 72 / 75 MB, M4A none / 80 MB; highest peaks 282-446 MB before and 259-439 MB after. The figures per format are
one to four preparations each and move by that much from run to run.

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

## Step 6c: Prepare can audition during a set on the low tier (`2026-12-15-windows-step6c-*.md`)

The low tier's limit was 2D + P = 233 MB, with no room for Prepare's audition (A = 173 MB), which may not go over the
budget while a set plays: on an 8 GB machine it never loaded during a set (step 6b's `-low` run). It is now
2D + A + P = 405 MB, the same as the standard tier's 2D + max(D, A) + P; the tiers differ in the spare for a reroll
back, which the low tier never keeps. Same machine, crate and 15-minute session, both with `--tier low`, back to back:
`-before-low` is main (fd21734) with only this step's `scripts/verify-memory.mjs` (it now says whether the audition
loaded), `-low` this change.

| app renderer, low tier | before (main) | **after** |
|---|---|---|
| median | 207 MB | **208 MB** |
| 95th percentile | 287 MB | **289 MB** |
| peak | 296 MB | **452 MB** (Prepare's audition with two decks) |
| time above 500 MB | 0.0% | **0.0%** |
| highest during a blend | 295 MB | 295 MB |
| steady state (decks) | 207 MB (73 MB, 1) | 208 MB (72 MB, 1) |
| whole app median / 95th / peak | 741 / 855 / 1,598 MB | 654 / 901 / 1,940 MB |
| decode helper median / 95th / peak | 25 / 251 / 1,187 MB | 24 / 279 / 1,190 MB |
| ledger limit / most held / waits | 233 / 218 MB / 0 | 405 / 313 MB / 1 |
| Prepare's audition during the set | **did not load** in the 20 s Prepare was open | loaded 5.1 s after Prepare opened (173 MB) |
| lock-ins with the deck ready | 2 of 3 | 3 of 3 |

- **The renderer peak is the audition**, 452 MB: two decks (67 + 72 MB), the audition's 173 MB and the rest. That is
  the standard tier's figure in step 6b (455–457 MB), under the 700 MB target with ~250 MB to spare.
- **The audition waited 2.3 s** for its turn ("Prepare waited 2.3 s to load … while the set needed the memory"), then
  loaded; it never went over the budget (0 times over the limit, ledger peak 385 MB of 405).
- **The whole app's peak** moved from 1,598 to 1,940 MB because the M4A audition's decode now runs in the helper
  during the set (1,190 MB helper peak); before, it never ran. Whole-app memory is the follow-up issue's subject.
- **Lock-in 2 of 3 before** (8:02, still preparing) is main's run and the script's Reroll every 15 s landing just
  before a lock-in, as in step 6b's eager run; no deck was late in either run.
- Per-format preparation peaks (added, alone, median): before AIFF 73, FLAC 84, MP3 80, Ogg 80 MB (M4A had no
  preparation alone); after AIFF 73, FLAC 81, M4A 80, WAV 74 MB, MP3 2 MB (its preparation replaced a deck released
  just before it; largest 86 MB). Decode helper peaks unchanged (AIFF/WAV ~290, FLAC/MP3/Ogg ~570–620, M4A ~1,190 MB).
- **Seeking the audition** (not a memory change, same PR): `DeckCore.seek` keeps the old place playing until one
  fade before the new start, then cross-fades, instead of fading out at once and leaving ~20 ms of silence before
  the audition's 30 ms start-ahead. Unit-tested on a steady 1 kHz tone (`deckCore.test.ts`): 0 ms below −60 dBFS
  (1 ms RMS) at any phase or lead, against 19.3 ms before. Nobody has listened to it.

## Step 6b: decks hold an Int16 source and a stretch plan (`2026-12-15-windows-step6b-*.md`)

A deck no longer holds the stretched Float32 record. The decode helper returns the played window of the record as
Int16 with a scale per 256 frames, plus the stretch plan; the deck's worklet synthesises the stretched audio through
the plan as it plays (`src/dsp/deckSource.ts`, `StretchedReader`). Prepare's audition holds the record as Int16 on
the same worklet. And the next record's deck is prepared 128 beats before its transition instead of as soon as it is
chosen (the spare-deck experiment, below). Same machine, crate and 15-minute session (a Reroll every 15 s, Prepare
opened half-way with a cue output), one after the other:

- `-before`: main (ca376fe).
- `-eager-after` and `-eager-low`: the Int16 decks, every deck still prepared as soon as it is planned (0d8fb42).
- `-ahead64`: the same build preparing 64 beats ahead (`--prepare-ahead 64`): the experiment.
- `-after` and `-low`: what this step ships, 128 beats ahead (f80770b); `-low` with `--tier low`.

| app renderer | before (main) | Int16 decks, eager | 64 beats ahead | **after** (128 ahead) | after, low tier |
|---|---|---|---|---|---|
| median | 420 MB | 287 MB | 202 MB | **206 MB** | 210 MB |
| 95th percentile | 447 MB | 314 MB | 283 MB | **287 MB** | 288 MB |
| peak | 900 MB | 487 MB | 444 MB | **457 MB** | 297 MB |
| time above 500 MB | 4.2% (37 s) | 0.0% | 0.0% | **0.0%** | 0.0% |
| highest during a blend | 567 MB | 368 MB | 290 MB | **290 MB** | 293 MB |
| steady state (decks) | 424 MB (275 MB, 2 decks) | 288 MB (144 MB, 2) | 202 MB (72 MB, 1) | **206 MB (72 MB, 1)** | 210 MB (72 MB, 1) |
| everything else in the steady state | 145 MB | 145 MB | 133 MB | 134 MB | 137 MB |
| whole app median / 95th / peak | 889 / 1,232 / 2,169 MB | 813 / 1,185 / 2,155 MB | 718 / 862 / 1,928 MB | **713 / 936 / 1,924 MB** | 734 / 914 / 1,948 MB |
| decode helper median / peak | 26 / 1,187 MB | 25 / 1,187 MB | 23 / 1,189 MB | 24 / 1,189 MB | 25 / 1,188 MB |
| ledger limit / most held / waits | 1,058 / 736 MB / 4 | 405 / 318 MB / 4 | 405 / 318 MB / 0 | 405 / 391 MB / 1 | 233 / 216 MB / 0 |
| preparations in 15 min | 54 | 55 | 8 | 14 | 14 |
| lock-ins with the deck ready | 3 of 3 | 2 of 3 | 3 of 3 | 3 of 3 | 3 of 3 |

How to read it:

- **Every renderer target of #16 is met**, on both tiers: median ≤ 400 MB, peak ≤ 700 MB, ≤ 1% above 500 MB.
- **A deck is 64–73 MB** (the largest measured: 72.8 MB, a 44.1 kHz MP3 decoded at 48 kHz), where it was 129–147 MB
  of Float32. Half for 16 bits, and the source is the unstretched window, so 1/ratio of the stretched length. That
  makes D = 80 MB (rounded up) and P = the reference deck source, 72.5 MB; the limits are 2D + P = 233 MB (low) and
  2D + max(D, A) + P = 405 MB (standard), from 827 / 1,058 MB (`src/renderer/src/engine/memoryBudget.ts`). Step 6c
  made the low tier 2D + A + P = 405 MB, so Prepare's audition loads there during a set (above).
- **Added per preparation** is now the deck source for every format: median 71–81 MB alone in the renderer (eager
  run: AIFF 74, FLAC 81, M4A 78, MP3 80, Ogg 80 MB; WAV 71 MB in the run before it), against ~150 MB of stretched
  Float32 before. AIFF and WAV read "2–3 MB" before only because their preparation replaced a deck released just
  before it. The decode helper's peaks did not change (AIFF/WAV ~290 MB, FLAC/MP3/Ogg ~590–620 MB, M4A 1,185 MB): it
  still decodes the whole file in Float32 (step 5's subject).
- **The renderer peak is still Prepare's audition**, now 457–487 MB (was 900): two decks, the audition's 173 MB
  (the record as stereo Int16 on its worklet, 115 MB, and a mono Int16 copy for the waveform, 58 MB; it was a
  230 MB Float32 `AudioBuffer` beside the 230 MB decoded record), and the decode's transient memory. The audition
  no longer holds two copies of the same samples, but it does hold the playable stereo and a mono derivative for
  drawing; one mono-only copy would save 115 MB more at the cost of auditioning in mono (not done). On the low tier
  the audition waits while a set plays, as its formula says (no A in it): in `-low` Prepare showed the record but did
  not load its audio in the 20 s it was open.
- **The spare-deck experiment.** Eager preparation kept a second deck (and the preparation of every reroll's pick)
  in the renderer for most of each record. Preparing the next deck 64 beats before its transition cut the
  preparations from 55 to 8 (a Reroll far from its lock-in costs none now) and took the median from 287 to 202 MB with every deck ready at its lock-in, none late, no
  alert. The app ships 128 beats (a minute at 126 BPM; at least the lock lead + 32), for twice the margin on a
  slower machine or behind a blend the ledger waits for: 206 MB, also 3 of 3 ready. Preparations took at most 3 s
  here; on a slower machine that margin has not been measured.
- **Lock-in 2 of 3 in the eager run** (8:01): a Reroll at 7:59.8, 0.4 s before the lock-in, so its deck could not be
  ready; it was 2 s later, 15 s before its transition. The script's Reroll every 15 s causes that by chance; no deck
  was late.
- **The low tier's "ledger peak 336 MB (over the limit)"** is before the session, in the analysis of a ten-minute
  record, which may go over the budget when no set is playing (step 2's design; the analysis moves under the ledger
  properly in step 8). During the session: never over the limit.
- **Golden check**: identical for all nine records in every run (the helper's prepared deck rendered through its
  plan, compared with the app window's).

## Step 6a: the stretcher split into a plan and an overlap-add (`2026-12-15-windows-step6a-*.md`)

Pure DSP: `timeStretch` is now `planStretch` followed by `synthesizeStretch` and gives the same samples bit for bit
(`src/dsp/stretchPlan.test.ts`, and 0 mismatching samples over the reference crate in `benchmarks/stretch/`). No
caller changed, so the app holds exactly what it held; the runs only confirm nothing regressed. Same machine, crate
and 15-minute session, back to back: `-before` is main (de4c961, steps 1–3), `-after` the change on top of it
(both measured before step 4 was merged).

| | before (main) | after | |
|---|---|---|---|
| median | 437 MB | 420 MB | |
| 95th percentile | 673 MB | 655 MB | |
| peak | 1,576 MB | 1,416 MB | before: Prepare's M4A audition decode; after: an M4A preparation |
| time above 500 MB | 15.1% | 10.8% | |
| steady state | 434 MB, decks 287 MB | 420 MB, decks 275 MB | |
| median added per preparation: AIFF / WAV / FLAC / MP3 / Ogg / M4A | — / 324 / 568 / 540 / 557 / 1,123 MB | 317 / 332 / 572 / 541 / 549 / 1,121 MB | |

The differences are run-to-run variation (which records the rerolls land on, which one Prepare opens), not this
step: the per-format preparation figures agree within 10 MB. The saving comes in step 6b, when decks hold an Int16
copy of the source plus the plan (about 115 KB per ten minutes) instead of the stretched Float32 record.

## Step 4b: every decode in a disposable helper process (`2026-12-15-windows-step4b-*.md`)

Every `decodeAudioData` (deck preparation, Prepare's audition, the analysis) now runs in a hidden helper window
started for one job and destroyed after it. Decks are decoded, cut and stretched there; only the stretched deck comes
back to the app renderer. Same machine, same crate, same 15-minute session, back to back: `-before` is main
(de4c961), `-after` is the change. The figures are private bytes. Since this step every report shows the app
renderer, the decode helper and the whole app side by side, and checks that the helper ran in its own process.

| | before (main) | after | |
|---|---|---|---|
| renderer median | 434 MB | 424 MB | still above 400: two Float32 decks (278 MB) plus 146 MB of everything else |
| renderer 95th percentile | 660 MB | 448 MB | |
| renderer peak | 1,560 MB | 909 MB | both are Prepare's M4A audition during a set (see below) |
| renderer time above 500 MB | 13.0% | 4.2% | |
| renderer, highest during a blend | 858 MB | 564 MB | |
| renderer steady state | 427 MB (decks 287) | 427 MB (decks 278) | unchanged, as expected |
| added to the renderer by one preparation, median: AIFF / WAV | — / 325 MB | 2 / 1 MB | the stretched deck replaces the one it follows |
| … FLAC / MP3 / Ogg / M4A | 554 / 543 / 520 / 1,128 MB | 155 / 150 / 151 / 147 MB | the incoming stretched deck (~140–150 MB), nothing else |
| decode helper peak per preparation, median: AIFF / WAV / FLAC / MP3 / Ogg / M4A | — | 414 / 415 / 619 / 590 / 610 / 1,184 MB | the spike now lands here, then the process ends |
| decode helper, overall | — | median 26 MB (the idle helper started ahead), peak 1,189 MB | |
| whole app median / peak | 939 / 2,238 MB | 916 / 2,162 MB | **not improved**: the spike moved, it did not shrink |
| GPU process median / peak | 389 / 718 MB | 309 / 695 MB | unchanged in kind (follow-up issue) |
| preparation time, median / longest | 2.0 / 3.3 s | 2.1 / 2.8 s | starting a helper ahead keeps the window's start off the critical path |

How to read it:

- **The renderer peak is now Prepare's audition, not the decoder.** At 7:34 the renderer held two decks (281 MB) and
  628 MB of everything else: the M4A record decoded in the helper and transferred whole (230 MB, Float32 at 48 kHz),
  plus the audition's own `AudioBuffer` copy of it (230 MB), plus the cue output's context. The audition still holds
  a whole Float32 record and briefly two; holding it as Int16 (revised plan, old step 8) is what removes that.
- **Isolation held**: 57 distinct helper pids, none of them the app window's. One helper at a time; the median
  "helper" figure is the idle helper waiting for the next job.
- **Golden check**: before the session all nine records were decoded and prepared once in a helper and once in the
  app window at 48 kHz: SHA-256 identical for every format, both the whole decode and the prepared deck.
- **Lock-in:** in the after run one of three lock-ins (8:02, just after Prepare's M4A audition) found its deck still
  preparing; no alert was shown and no deck was late. The before run had 3 of 3. One run each: not enough to call it
  a regression or not.

**Re-run after merging step 4 (`2026-12-15-windows-step4b-merged.md`, commit 41fcc19).** With step 4 merged, the
helper also decodes only the play's window of a WAV or AIFF record, by range. One more 15-minute run on the same
machine, by the reviewer:

| | step 4b (above) | step 4b + step 4 in the helper | |
|---|---|---|---|
| renderer median / 95th percentile / peak | 424 / 448 / 909 MB | 426 / 567 / 884 MB | peak again Prepare's audition (an MP3 this time, at 7:34) |
| renderer time above 500 MB | 4.2% | 7.1% | 26 s while Prepare was open (7:39–8:06), and 38 s in three blends (4:21, 8:52, 13:22; 9–15 s each) where the next deck (WAV, prepared during the blend) was held beside both playing decks: three decks, ~570 MB. Which record lands in a blend is random; one run each |
| renderer steady state | 427 MB | 429 MB (decks 284) | |
| decode helper peak per preparation, median: AIFF / WAV | 414 / 415 MB | 350 / 344 MB | the window instead of the whole file |
| decode helper, others (FLAC / MP3 / Ogg / M4A) | 619 / 590 / 610 / 1,184 MB | 610 / 587 / 567 / 1,184 MB | unchanged, as expected |
| whole app median / peak | 916 / 2,162 MB | 919 / 2,076 MB | |
| golden check (9 formats, decode and prepared deck) | identical | identical | the windowed WAV/AIFF deck in the helper against the whole decode in the app window |
| lock-in | 2 of 3 ready | 3 of 3 ready | |

## Step 5a: streaming MP3 decode with WebCodecs, decks converted to the device rate (`2026-12-18-windows-step5a-*.md`, 0.1.3)

MP3 records are demuxed in-house (`src/dsp/demux/mp3.ts`) and decoded by WebCodecs `AudioDecoder` in the decode
helper (in the app window's deck worker only when no helper can start). A deck decodes only the part it can play, at
the file's own rate. Every deck at another rate than the device's (WAV, AIFF, and now MP3) is then converted to the
device rate once, in the helper, by `src/dsp/resample.ts`: a 32-tap windowed sinc like Chromium's own converter. Before
0.1.3 those decks were converted while playing by the deck's 4-point interpolator, which on 44.1 kHz audio at a 48 kHz
device loses 0.4 dB at 10 kHz, 2 dB at 16 kHz and 3 dB at 18 kHz. Files the demuxer will not stream go to Chromium's
decoder as before.

Same machine, crate and 15-minute session, one after the other: `-before` is main at 0.1.2 (d7ea636), `-after` the
change (2a36ad7 plus what was committed as 841b5d4). The local machine was also running a game during both runs, so
its timings are not comparable; the nightly runs below are.

| | before (0.1.2) | after | |
|---|---|---|---|
| app window median / p95 / peak | 197 / 274 / 441 MB | 193 / 272 / 438 MB | unchanged |
| decode helper peak, MP3 deck | 586–595 MB | 550 MB | streamed, then converted to 48 kHz |
| decode helper peak, WAV / AIFF deck | 387–391 MB | 475 / 441 MB | the converted span is held next to the decoded one |
| decode helper peak, M4A (the whole app's peak) | 1,185–1,188 MB | 1,188 MB | not streamed yet (#28) |
| whole app median / peak | 492 / 1,782 MB | 511 / 1,906 MB | |
| lock-ins ready | 3 of 3 | 3 of 3 | |
| golden check (helper against app window, 9 formats) | identical | identical | |

Nightly memory job on the hosted runners (3 × 15 minutes each; run 50277761188 on main, 50284421522 on the change).
The macOS runner's device runs at 48 kHz, so its MP3, WAV and AIFF decks are converted; the Windows and Linux runners'
dummy devices run at 44.1 kHz, so nothing is converted there and the MP3 decks are the streamed samples themselves.

| highest decode-helper peak | macOS (48 kHz) | Windows (44.1 kHz) | Linux (44.1 kHz) |
|---|---|---|---|
| MP3 | 942 → 678 MB | 570 → 414 MB | 505 → 379 MB |
| WAV | 457 → 608 MB | 388 → 387 MB | 254 → 375 MB |
| AIFF | 490 → 531 MB | 384 → 386 MB | 373 → 371 MB |

Every run passed its gate with every lock-in ready (9 of 9 per system). The slowest preparation of a ten-minute record
on any runner was 3.7 s (an MP3 on macOS; 3.4 s on main), under the 8 s for which Reroll and the manual pick close
before a lock-in. A further nightly run after the converter was made about 40% faster (50285070539, 796b5aa) passed
too, every lock-in ready; its slowest preparation was 4.5 s (an MP3 on macOS; WAV/AIFF at most 3.3 s there), which
says how much these timings vary from runner to runner (v0.1.2's slowest seen was 4.8 s).

**Sound.** `pnpm verify:decode` decodes 21 MP3 files both ways in the built app. Streamed, every one it accepts is
Chromium's decode to the sample (same length, 0 samples of offset, every sample identical, every window identical to
the whole decode); five kinds it refuses (junk or zeros before the first frame, junk between frames, joined files) go to
Chromium's decoder, as do a Xing frame with a CRC and a VBRI header. Converted to 48 kHz, the deck's audio is compared
with what a 0.1.2 deck played (Chromium's decode at 48 kHz): 0 samples of offset, level within 0.001 dB, and the
difference 73.6–85.4 dB below the music (the gate is 60 dB). With the deck's 4-point interpolator instead, the same
comparison gave 14–30 dB.

The helper's free-memory gate keeps Chromium's figure for MP3 (a file the demuxer refuses still needs it); its WAV/AIFF
row was raised to the converted decks' peaks (`src/main/deckBuilder.ts`).
