# Privacy: usage reporting in XJ Selector

**XJ Selector** (and its free demo edition, **XJ Selector Demo**) can send a few anonymous usage numbers to **Signal**, Outright Mental's own first-party, aggregate-only analytics service. This page says exactly what the app asks, what is sent, where it goes, what is never sent, and how to say no. The privacy policy is at [xjmusic.com/privacy#selector](https://xjmusic.com/privacy#selector).

**In short**

- **No build reports anything yet.** Usage reporting needs the public key of the app's Signal stream, and that key is empty in the code today (`SIGNAL_STREAM_KEY` in [`src/main/usage.ts`](src/main/usage.ts)). A build without a key has no reporting in it at all: it counts nothing, asks nothing and sends nothing, and **Settings › Privacy** says *This build does not report usage.* Everything below describes what a build with a key does.
- **It asks first.** Once the main window is in use, the app asks *Help improve XJ Selector?*, with **Yes, share** and **No thanks** side by side and equal. **Nothing is sent unless you say yes.** A no is remembered and never asked again.
- **It is a few numbers.** When a set ends and when you quit, the app sends a summary of about a hundred bytes: how long it was open, which screens you used, which major features you touched, how long a set played, and whether anything failed. Every value is a number.
- **It is never about you or your music.** No name, account or identifier of any kind. No track, artist, playlist, file or folder names. No audio. Nothing you type.
- **You can see it and change your mind.** **Settings › Privacy** shows the next summary as rows you can read, the exact bytes under them, the last five that were sent, and the switch *Share anonymous usage numbers*.
- **You can turn it off for good**, whatever was answered: set the environment variable `SIGNAL_DISABLE=1`.
- **A run from a checkout never reports.** `pnpm dev`, the tests and the self-test have no reporting in them, whatever key the code carries. Only a packaged build can report.

## What the app asks

Once the library has opened and the welcome pages are done, the app asks, one time:

> **Help improve XJ Selector?**
>
> If you say yes, the app sends a few anonymous numbers when a set ends and when you quit: how long it was open, which screens you used, which features you touched, how long a set played, and whether anything failed. Never your name, an account or any identifier, never your music, your files or the names of your tracks and playlists, and nothing you type. They go to Signal, Outright Mental's own analytics service, which keeps only daily totals. Nothing is sent unless you say yes. You can see exactly what is sent, and change your mind any time, in Settings › Privacy.
>
> **[ Yes, share ]  [ No thanks ]**
>
> *What exactly is sent?* · *Privacy policy*

- The two answers are the same control, the same size and the same weight, and neither is the default: Enter answers nothing.
- *What exactly is sent?* opens Settings › Privacy, with the live summary and the switch.
- Closing the question without answering (Escape, or going to look at what is sent) is no answer. Nothing is kept and nothing is sent, and the question comes back at the next launch.
- The question never comes up while a set is playing or being started.
- Before you answer, the session is counted **in memory only**. If you say no, or never answer, it is thrown away. Nothing is written to your disk and no request is made before you answer.

## Exactly what is sent

One summary per session, posted when the app quits. If you stop a set in which at least one automatic transition played, the numbers so far are sent then, as a part of the same session, and the rest follows when you quit; so a session whose end never gets sent (the computer was switched off, the app crashed) has still been counted. A summary is small: a test session that used every feature on this list came to 107 bytes.

This is the full list, matching the catalog in [`.signal/catalog.yaml`](.signal/catalog.yaml). Nothing outside this list can be sent: the summary is a fixed binary layout of numbers, and Signal has no field that could carry text.

Times are sent as one of 16 ranges ("buckets"), never as exact values. Counts are per session.

### The summary's header

| Field | What it is |
|---|---|
| Catalog digest | 8 bytes that say which version of this list the summary follows |
| Nonce | 8 random bytes, new for every summary, so a summary sent twice is counted once. Signal keeps it 48 hours, only to drop duplicates. It is not an identifier: the next summary has a new one |
| Local day | Which day it is where you are, as days since 2026-01-01 |
| Install age | Days since the app was first used on this computer, capped at 400 |
| Flags | Whether this is the first summary today, this week, this month, and from a new install. This is how Signal counts daily, weekly and monthly users without any identifier |
| Channel | Where this build came from: one of the eight under [Channels](#channels) |
| Platform | Windows, macOS or Linux |
| Device class | One of four tiers, worked out on your computer from the number of CPU cores and the amount of memory. Never a model, a GPU or any hardware name |
| Language | `en` if the app runs in English, otherwise `other` |
| Traits | One bit: whether the built-in Demo Crate was added on the install's first day |

### Channels

The channel says how a build reached you, and whether it is the demo. It is fixed when the app is built ([`src/main/usage.ts`](src/main/usage.ts)), and it is the same for everyone with that build.

| Channel | The build |
|---|---|
| `direct` | XJ Selector, built for no store (built from this repository, or handed over as a file) |
| `steam` | XJ Selector from Steam |
| `msstore` | XJ Selector from the Microsoft Store |
| `macappstore` | XJ Selector from the Mac App Store |
| `direct_demo`, `steam_demo`, `msstore_demo`, `macappstore_demo` | XJ Selector Demo, the free edition with a library of 10 tracks, from the same four places |

There is no channel for a run from a checkout, because such a run reports nothing.

### Signal's core numbers (every Signal stream has these)

| Id | Name | What it is in XJ Selector |
|---|---|---|
| 1 | `sessions` | 1: one session ended |
| 2 | `playtime_s` | Seconds the app was open, not counting time the computer was asleep |
| 3 | `session_length` | The same, as a range |
| 4 | `core_milestones` | Steps reached for the first time on this install: launched, first key or click, main window up, a set started, the first automatic transition of a set played, a set started a second time, Settings › Privacy opened, quit cleanly |
| 5 | `time_to_core_loop` | The first time a set is started on this install: seconds from launch to that start, as a range |
| 6 | `exit_node` | The screen the session ended on (from the list of screens below) |
| 7 | `return_from_node` | The screen the previous session ended on, sent with the next session |
| 8 | `return_gap` | Days since the previous session, as a range |
| 9 | `unclean_prev_exit` | The previous session did not end cleanly: the app crashed or was killed. This is how crashes are counted, with no crash report |
| 11 | `input_device` | Whether a key or a mouse button was pressed in the session |
| 15 | `consent_events` | Counted once, in the session where you say yes |
| 16 | `session_outcome` | What kind of session it was, worked out on your computer: bounced (under a minute, no set started), explored (no set played a transition), played (a set played a transition) or deep (three or more sets did). Signal's fifth kind, stuck, is never used by XJ Selector |

Signal's core also has ids 10 (frame rate), 12 (a "how is it going?" pulse), 13 (a store review request) and 14 (a feedback form). **XJ Selector never records any of them**: it has no pulse, no review request and no feedback form ([`.signal/sentiment.yaml`](.signal/sentiment.yaml)), so those numbers are never in its summaries.

### XJ Selector's own numbers

| Id | Name | What it is | Answers |
|---|---|---|---|
| 32 | `screens` | Moves from one screen to the next (from the list of screens below), and how many times each move was made | Q1 |
| 33 | `getting_started` | Steps reached for the first time on this install: music imported, a record prepared, three records prepared in one playlist, a set started, the first transition heard through (the tutorial's five steps, counted by the same facts the tutorial ticks them by), and the Demo Crate added | Q2 |
| 34 | `features` | Times each major feature was used: an import of files or folders, the Demo Crate, a record confirmed in Prepare, suggestions accepted without opening the records, a set started, Stop pressed during a set, the next record drawn again during a set, the next record picked by hand | Q4 |
| 35 | `set_length` | Seconds each set played for, as a range | Q3 |
| 36 | `transitions` | Automatic transitions that played to their end | Q3 |
| 37 | `demo_limit` | In the demo edition: times music was added to a library that was already full, and times *Get the full version* was clicked | Q7 |
| 38 | `failures` | Times an import ended with a file it could not take (damaged, unplayable, unreadable or empty; a file that is already in the library is not a failure), times an analysis could not read a file, and times the audio output chosen in Settings was disconnected. Only the count: never the file, the device or the message | Q5 |

**The screens**, the only places a move can be between: `welcome` (the first-run pages), `library`, `prepare`, `perform`, `connections`, `settings`. These are the app's own screens, never the names of what is in them.

Each number answers a question a maintainer acts on, in [`.signal/questions.yaml`](.signal/questions.yaml): Q1 which screens are used and in what order; Q2 how far a new DJ gets toward the first automatic transition; Q3 how long sessions and sets are, and whether people come back; Q4 which features are used; Q5 how often the app crashes or fails; Q6 how many say yes; Q7 how the demo's ten-track limit is met.

## What is never sent

- Your name, email, account, or any identifier: no install id, device id, machine name, user name, serial number or advertising id.
- Your music: no track, artist, album, playlist, file or folder names or paths, no audio, no beat grids, cues, labels or anything else you prepare.
- Your services: nothing about your Spotify, YouTube or Beatport accounts, and none of their keys or tokens.
- Anything you type.
- Logs, error messages, stack traces or crash reports.
- Your IP address is never stored (see below).
- Your precise location, your hardware model, the name of your audio device, or your exact screen, CPU or GPU.

The window you see cannot send anything by itself: its Content-Security-Policy allows no connection to anywhere outside the app. It can only tell the app's main process that one of a fixed list of things happened ([`src/shared/usage.ts`](src/shared/usage.ts)), as a name from that list with no number and no text attached, and the main process refuses anything else.

## Where it goes

- To **Signal**, Outright Mental's own analytics service, at `https://in.signal.outright.io/v1/s`. Outright Mental Inc owns XJ Selector and runs Signal, so it is first-party: **no third-party analytics company receives any of it**, and nothing is sold or shared.
- Signal runs on Amazon Web Services in the United States. As with any web request, its edge sees your IP address in order to answer; it adds the **country** the request came from to the day's totals, and **does not store the IP address**.
- Signal **adds each summary into daily totals and keeps only the totals**. The summary itself is not kept. A total is never tied to a person or a computer, and any count under 10 is never shown.
- The key in the request names the app's stream, `xj-selector`. It is the same in every copy of the app and is public: it says which app the numbers are for, not who sent them.
- After a yes, and at most once a day, the app also asks Signal whether the stream is still taking summaries (`GET https://in.signal.outright.io/v1/k/…`, with the same public key and the catalog digest, and nothing else). If Signal answers that a version of the app should stay silent, that version sends nothing more.
- At most eight requests are made in a day, that daily check among them.
- The requests are made by the app's main process with Electron's own networking, so your system's proxy settings are followed.

## What is kept on your computer

Nothing, until you answer. After that, two small files in a `signal` folder inside the app's own data folder:

| System | Folder |
|---|---|
| Windows | `%APPDATA%\XJ Selector\signal` |
| macOS | `~/Library/Application Support/XJ Selector/signal` |
| Linux | `$XDG_CONFIG_HOME/XJ Selector/signal` (`~/.config/XJ Selector/signal` when that variable is not set) |

- `state.json`: your answer; after a yes, the running totals the next summary's flags are worked out from (first day used, last day seen, which steps were ever reached); and the last five summaries sent, so Settings › Privacy can show them.
- `spool.bin`: after a yes, summaries waiting to be sent, if the last send failed (at most 32, and 8 KB). They are sent at the next launch.

If you say no, the only thing kept is the no itself, so the question is not asked again. **Reset local stats** in Settings › Privacy deletes the rest and keeps your answer.

The demo and the full edition share the app's data folder, so an answer given in one holds in the other where they share that folder. A store's sandboxed build keeps the same two files inside its own container.

## How to say no, change your mind, or turn it off for good

- **Say no** at the question. Nothing is sent, ever, and you are not asked again.
- **Change your mind** any time in **Settings › Privacy**: switch *Share anonymous usage numbers* on or off. Switching it off throws away the session so far and anything waiting to be sent, at once, and nothing more leaves.
- **Turn it off for good on a computer**, whatever was answered, for a shared machine, a lab, or because you want to be sure. Any one of these three stops it before it starts: nothing is counted, written or sent, the question is never shown, and the switch in Settings › Privacy says why it cannot be moved.
  - the environment variable `SIGNAL_DISABLE=1`;
  - the argument `--no-telemetry` when the app is started;
  - an empty file named `signal-disable` in your configuration folder: `%APPDATA%` on Windows, `$XDG_CONFIG_HOME`, `~/.config` or `~/Library/Application Support` on macOS and Linux, or `/etc`.
- **Builds that never report**, with no switch needed:
  - a run from a checkout (`pnpm dev`, `pnpm smoke`, the unit tests): the app is not packaged, so it has no reporting client at all;
  - any build with no stream key. The key in the code is empty today, so that is **every released build**, and every build you make yourself from this repository as it is: nothing is reported until a key is added to `src/main/usage.ts`, in the open. (Whoever builds the app can give a build another stream's key with `SELECTOR_SIGNAL_KEY`, to try reporting against a stream of their own. No released build is made that way.)

## Where the code is

All of it is in this repository, to read and to build:

- [`.signal/`](.signal/): the catalog Signal reads the numbers against. [`catalog.yaml`](.signal/catalog.yaml) is the list above; [`questions.yaml`](.signal/questions.yaml) says what each number is for; [`consent.yaml`](.signal/consent.yaml) says it is opt-in; [`stream.yaml`](.signal/stream.yaml) names the channels; [`copy/en.yaml`](.signal/copy/en.yaml) is the wording of the question and the panel.
- [`src/main/usage.ts`](src/main/usage.ts): the stream's public key (empty today), the edition and the channel of a build. It sends nothing.
- [`src/main/usageReporting.ts`](src/main/usageReporting.ts): the app's side, in the main process. It decides whether a build reports at all, holds the one client, turns each thing that happened into the catalog's numbers, and sends at quit, waiting at most a second.
- [`src/main/signal/catalog.mjs`](src/main/signal/catalog.mjs): the catalog's constants, generated from `.signal/` by Signal's command line.
- [`src/shared/usage.ts`](src/shared/usage.ts): the closed list of things the window can say happened.
- [`src/renderer/src/usage/`](src/renderer/src/usage/): what the window notices ([`watch.ts`](src/renderer/src/usage/watch.ts), [`facts.ts`](src/renderer/src/usage/facts.ts)), the question ([`UsageQuestion.tsx`](src/renderer/src/usage/UsageQuestion.tsx)) and Settings › Privacy ([`PrivacyPanel.tsx`](src/renderer/src/usage/PrivacyPanel.tsx)).
- [`vendor/signal/`](vendor/signal/): Signal's client for Node and Electron, vendored, unchanged. It adds the session's numbers up in memory, makes the summary's bytes, keeps the two files and sends. It has no dependencies. [`SHA256SUMS`](vendor/signal/SHA256SUMS) pins every file of it, and [`src/main/signal/vendor.test.ts`](src/main/signal/vendor.test.ts) holds the copy to those sums.
- The tests that hold the promises on this page: [`src/main/usageReporting.test.ts`](src/main/usageReporting.test.ts) (nothing is written or requested before a yes; a no keeps only the no; no client without a packaged build and a key; every name maps to its number and anything else is refused; quitting never waits past its bound).

## Changing what is sent

The catalog only grows: a number, once Signal knows it, keeps its meaning for ever, and one that is no longer wanted is retired, never reused. Any change to what is sent is a change to `.signal/` in this repository, in the open, and to this page. A new kind of data comes with a new `consent_version` in [`.signal/consent.yaml`](.signal/consent.yaml), which asks everyone the question again, including those who said yes.
