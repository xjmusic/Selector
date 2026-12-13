/**
 * Every word the tutorial says, in one place. Bar lines are a bold lead and a
 * plain remainder on ONE line of a 40 px bar: at the smallest window (1100 px)
 * about 105 characters fit beside the step chip and a button; longer lines
 * truncate with the whole text in the tooltip, so the lead must carry the
 * instruction on its own.
 */
import type { PrepareStepId } from '../prepare/prepareSteps'

export const COPY = {
  step1: {
    lead: 'Import your music.',
    text: 'Drop a folder or files anywhere on this window. Three records are enough for a first mix.',
    importCallout: 'Or click here to choose files or a folder.',
    offLead: 'Next: import your music.',
    importingLead: 'Importing your music…',
    importingText: 'Analysis starts by itself as soon as the first files are in.',
  },
  demo: {
    creatingLead: 'Making the demo crate…',
    creatingText: 'Six synthesized records, prepared for you. You can import your own music meanwhile.',
    readyLead: 'The demo crate is ready.',
    readyText: 'Open Perform and press Start to hear it mix, or import your music now.',
    startLead: 'Press Start,',
    startText: 'then hands off and listen: the demo crate mixes itself.',
    watchedLead: 'That was six synthesized records.',
    watchedText: 'Now do it with yours: import your music.',
  },
  step2: {
    analysingLead: 'Analysing your music…',
    analysingText: (done: number, total: number): string => `${done} of ${total}. A record can be opened as soon as it is ready.`,
    lead: 'Prepare your first record.',
    text: 'Pick one you know by heart and click Prepare.',
    rowCallout: 'Preparing means tagging your favourite part. Like setting a cue point at the drop: you do it once and it is saved.',
    openOwnText: 'Open one of your own records: the demo records are prepared already.',
    openOwnAction: 'Open a record of mine',
    offLead: 'Next: prepare your first record.',
    unreadableLead: 'None of your files could be read.',
    unreadableText: 'Import other files; the Library says what went wrong with each one.',
  },
  /** Mirrors the Prepare step strip; the strip itself carries the full help line just below. */
  prepare: {
    lead: (recordNumber: number, title: string): string => `Record ${recordNumber} of 3 · ${title}.`,
    analysing: 'Analysing… the grid appears in a moment.',
    steps: {
      grid: {
        text: 'Press Space and listen: the click should sit exactly on the kick.',
        callout: 'Like checking a beatgrid in Serato. The tempo is already detected; you confirm it by ear.',
      },
      prime: {
        text: 'Go to the drop you would play this record for and press P.',
        callout: 'Like setting a cue point at the drop. The Prime Drop always plays solo: nothing is mixed over it.',
      },
      breaks: {
        text: 'Check the Break before and after your Prime Drop; drag them if they are off.',
        callout: "Think mix-in and mix-out points. This record's Postprime Break is where the next record comes in.",
      },
      confirm: {
        text: 'Looks right? Confirm (Ctrl+Enter) and it is ready to play.',
        callout: 'Any later edit asks you to confirm again.',
      },
    } satisfies Record<PrepareStepId, { text: string; callout: string }>,
  },
  step3: {
    oneLead: 'One down. Prepare two more.',
    oneText: 'XJ Selector never repeats the most recently played half of a playlist, so three is where it starts choosing.',
    twoLead: 'One more to go.',
    twoText: 'With two records the set would just ping-pong between them.',
    /** On the second and third record the strip's help line says what to do; the bar says why three. */
    whyThree: (recordNumber: number): string =>
      recordNumber === 2
        ? 'Why three: XJ Selector never repeats the most recently played half of a playlist.'
        : 'The last one: with only two records the set would just ping-pong between them.',
    nextCallout: 'Next record (N). The second one goes faster.',
    importMoreLead: (missing: number): string => `Import at least ${missing} more.`,
    importMoreText: 'Three records is where XJ Selector starts choosing what comes next.',
    importMoreCallout: 'Add more files or a folder.',
    onePlaylistLead: 'Put three prepared records in one playlist.',
    onePlaylistText: 'A session plays from a single playlist: select records and use Add to playlist.',
    offLead: (missing: number): string => `Next: prepare ${missing} more record${missing === 1 ? '' : 's'}.`,
  },
  step4: {
    lead: 'Press Start.',
    text: 'Then keep your hands off for the first minute: it mixes by itself.',
    preparingLead: 'Getting the first records ready…',
    preparingText: (bpm: number): string => `at ${Math.round(bpm * 10) / 10} BPM, time-stretched with the pitch untouched.`,
    offLead: (ready: number): string => `${ready >= 3 ? `${ready} records are` : 'Three records are'} ready.`,
    offText: 'Next: start your first session.',
    demoPlayingLead: 'This is the demo crate playing.',
    demoPlayingText: (playlist: string): string => `To finish the tutorial, stop it, choose “${playlist}” and press Start.`,
  },
  step5: {
    againLead: 'Start again',
    againText: 'and let it run to the first mix: about a minute.',
    preLockLead: "It's playing.",
    preLockText: 'The next record is already chosen and on the timeline. Until it locks in, you can still change it.',
    lockCallout: 'Lock-in: after this there is not enough time left to swap the next record.',
    lockedLead: 'Locked in.',
    lockedText: (title: string, beats: number): string => `“${title}” joins in ${beats} beats: its Preprime Break lands on this record's Postprime Break.`,
    mixingLead: 'This is the mix.',
    mixingText: 'Highs, mids and lows cross separately; the lows swap in one move, so two basslines never clash.',
    waitingLead: "It's playing.",
    waitingText: 'Hands off for now: the next record is being chosen.',
    unsettledLead: 'The next record is joining late.',
    unsettledText: 'It took long to load, so the blend is re-timed into the time that is left.',
    offLead: 'Your first mix is playing.',
    offText: 'Go and watch it happen.',
  },
  done: {
    lead: "You've had the full XJ Selector experience.",
    text: 'It carries on like this, record after record. Now play on top of it:',
    touched: 'Hit a kill',
    planEdited: 'Drag a fade or Reroll',
    killCallout: 'Kill the lows on the playing record. Momentary effects snap back in phase when you let go.',
    rerollCallout: 'Not feeling the next record? Reroll (R) before it locks in, or drag any dot on the fades. Reset to auto puts the plan back.',
  },
  reference: {
    library: 'Drop a folder or files anywhere on this window to import.',
    prepare: 'P marks the Prime Drop, B adds a Break, Ctrl+Enter confirms, N opens the next record.',
    preflight: 'Three or more prepared records give XJ Selector a real choice of what comes next.',
    live: 'R rerolls the next record until it locks in; every dot on the fades can be dragged; ? lists the keys.',
  },
  actions: {
    library: 'Go to Library',
    prepare: 'Go to Prepare',
    perform: 'Go to Perform',
    done: 'Done',
    // The tutorial follows what has really been done, so it resumes there rather than starting over at "Import".
    restart: 'Resume tutorial',
  },
  hide: {
    title: 'Hide all tutorial tips?',
    message: 'The guide bar and the highlights go away on every screen. You can bring them back any time from Help → Show Tutorial Tips.',
    keep: 'Keep tips',
    confirm: 'Hide tips',
    toast: 'Tutorial tips hidden. Help → Show Tutorial Tips brings them back.',
  },
  restarted: 'Tutorial resumed: steps you have already done are ticked off.',
  completed: "You've had the full XJ Selector experience.",
} as const
