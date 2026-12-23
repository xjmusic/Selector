import { CORE } from '../contracts/core.mjs';
import { bucketOf } from '../wire/buckets.mjs';
import { encodeSummary } from '../wire/encode.mjs';
import { FLAG, HISTOGRAM_BUCKETS, MAX_INSTALL_AGE, MAX_PAYLOAD_BYTES } from '../wire/format.mjs';
import { DEFAULT_MAX_VALUE } from '../wire/format.mjs';

/**
 * The SDK pattern, as code (README §7.1): the reference the Godot addon and
 * the Dart package are written against, and what the golden fixtures are
 * generated from.
 *
 * It is the part of an SDK with no engine in it. Two things, both plain data:
 *
 *   the ledger    what an install remembers between sessions: the day it was
 *                 installed, the milestones it has ever reached, its sticky
 *                 trait bits, what the last session left behind. A host
 *                 persists it (and only once the player has said yes).
 *   the session   an accumulator of integers. Recording is an integer add
 *                 into a cell; nothing is allocated per frame, nothing is
 *                 written, nothing is sent.
 *
 * and one operation that matters: `end`, which folds the session into a
 * summary, the summary into bytes, and the session into the ledger.
 *
 * A session may also be sent in parts (README §7.1, "the menu"): `checkpoint`
 * folds what was played since the last one into a summary of its own and
 * leaves the session open, so a player who never quits cleanly has still been
 * counted. A sitting is still one session: the first summary of it counts the
 * session, each carries only the seconds played since the one before, and the
 * things that are true of a whole session (its length, its class, its frame
 * rate, what it was played with, where it ended) ride on the last.
 *
 * The host gives it everything it cannot know: the clock (seconds, monotonic),
 * the local day and month, the dimensions. So the same calls give the same
 * bytes in any language, and a fixture is nothing but a list of calls.
 *
 * Written to be ported line for line: integers, arrays and maps, no closures
 * that matter, no library. addons/signal/core/aggregator.gd and
 * sdk/dart/signal_core follow it name for name.
 */

/** Metric types, as small numbers: what generated catalogs carry. */
export const T = Object.freeze({
  COUNTER: 0, LABELED_COUNTER: 1, HISTOGRAM: 2, MILESTONE: 3, PATH: 4, EXIT_NODE: 5, RETURN_NODE: 6, OUTCOME: 7,
});

const TYPE_CODES = Object.freeze({
  counter: T.COUNTER, labeled_counter: T.LABELED_COUNTER, histogram: T.HISTOGRAM, milestone: T.MILESTONE,
  path: T.PATH, exit_node: T.EXIT_NODE, return_node: T.RETURN_NODE, outcome: T.OUTCOME,
});

/** The bits of the core milestone ladder (metric 4). */
export const MS = Object.freeze({
  BOOT: 0, FIRST_INPUT: 1, MENU: 2, CORE_LOOP_START: 3, CORE_LOOP_COMPLETE: 4, SECOND_CORE_LOOP: 5, SETTINGS_OPENED: 6, QUIT_CLEAN: 7,
});

/** Session classes (metric 16). */
export const O = Object.freeze({ BOUNCED: 0, EXPLORED: 1, PLAYED: 2, DEEP: 3, STUCK: 4 });

/** What a session was played with (metric 11's labels; MIXED is derived). */
export const INPUT = Object.freeze({ KBM: 0, GAMEPAD: 1, TOUCH: 2, MIXED: 3 });

/** A session shorter than this with no core loop started is a bounce. */
export const BOUNCE_SECONDS = 60;
/** Completed loops that make a session deep. */
export const DEEP_LOOPS = 3;
/** Frame-rate samples kept for a session's median: the most recent. */
export const FPS_SAMPLES = 64;
export const MAX_SESSION_SECONDS = 86_400;

/** Cells per label in a histogram, and per node in a path: how a cell index is laid out. */
const PATH_STRIDE = 32;

/**
 * A compiled catalog as an SDK holds it at run time: counts, not names.
 * This is exactly what `signal gen` writes into a stream's generated catalog.
 */
export function clientCatalog(compiled) {
  const { wire } = compiled;
  const metrics = new Map();
  let pathId = 0;
  for (const metric of wire.metrics) {
    const type = TYPE_CODES[metric.type];
    metrics.set(metric.id, {
      type,
      labels: type === T.OUTCOME ? 5 : (metric.labels ? metric.labels.length : 0),
      bits: metric.bits ? metric.bits.length : 0,
      scale: metric.scale ?? 1,
      max: metric.max ?? DEFAULT_MAX_VALUE,
    });
    if (type === T.PATH) pathId = metric.id;
  }
  return {
    digest: compiled.digest,
    stream: wire.stream,
    wire,
    metrics,
    ids: [...metrics.keys()].sort((a, b) => a - b),
    channels: wire.channels.length,
    languages: wire.languages.length,
    nodes: wire.nodes.length,
    traits: wire.traits.length,
    pathId,
  };
}

/** A new install's ledger. Every field is an integer or a map of integers. */
export function newLedger() {
  return {
    v: 1,
    /** The first local day the stream ran; -1 until it has. */
    install_day: -1,
    /** The latest local day seen: the day never goes back. */
    max_day: -1,
    /** The day, week and month of the last summary produced: what decides the first_* flags. */
    last_day: -1,
    last_week: -1,
    last_month: -1,
    /** 1 once any summary has been produced: the next is not a new install's. */
    sent_any: 0,
    /** Sticky milestone bits, by metric id. */
    ever: {},
    /** Sticky first-day trait bits. */
    traits: 0,
    /** What the last clean session left, for the next to pair with: -1 when there is nothing. */
    prev_exit_node: -1,
    prev_exit_day: -1,
    /** 1 while a session is open: found still 1 at the next start, the last one did not end cleanly. */
    open: 0,
    /** Lifetime totals: what the pulse and the review request are eligible on. */
    sessions: 0,
    playtime: 0,
    days: 0,
    last_played_day: -1,
    loops_started: 0,
    loops_completed: 0,
  };
}

/** A stored ledger, with anything missing filled in: an older build's ledger still loads. */
export function loadLedger(stored) {
  const ledger = newLedger();
  if (stored && typeof stored === 'object') {
    for (const key of Object.keys(ledger)) {
      if (key === 'ever') {
        if (stored.ever && typeof stored.ever === 'object') {
          for (const id of Object.keys(stored.ever)) ledger.ever[id] = Number(stored.ever[id]) || 0;
        }
      } else if (Number.isInteger(stored[key])) {
        ledger[key] = stored[key];
      }
    }
  }
  return ledger;
}

/** The week a day is in, as a number that changes every Monday. Day 0 (2026-01-01) is a Thursday. */
export function weekOf(day) {
  return Math.floor((day + 3) / 7);
}

/** The month key a host passes: `year * 12 + (month - 1)`. */
export function monthKey(year, month) {
  return year * 12 + (month - 1);
}

export class SignalCore {
  /**
   * @param {ReturnType<typeof clientCatalog>} catalog
   * @param {object | null} ledger a stored ledger, or null for a new install
   * @param {() => number} clock seconds, monotonic
   */
  constructor(catalog, ledger, clock) {
    this.catalog = catalog;
    this.ledger = loadLedger(ledger);
    this.clock = clock;
    this.session = null;
  }

  /** Whether a session is open. */
  get active() {
    return this.session !== null;
  }

  // ── A session's start ──────────────────────────────────────────────────────

  /**
   * Open a session.
   *
   * @param {number} day the local day, as whole days since 2026-01-01
   * @param {number} month the local month, as `monthKey(year, month)`
   * @param {number[]} dims `[channel, platform, device, lang]`
   */
  begin(day, month, dims) {
    const ledger = this.ledger;
    // The local day never decreases: a clock set back is the day it was.
    let today = day;
    if (today < ledger.max_day) today = ledger.max_day;
    ledger.max_day = today;
    if (ledger.install_day < 0) ledger.install_day = today;

    this.session = {
      day: today,
      month,
      dims: [dims[0], dims[1], dims[2], dims[3]],
      started: this.clock(),
      /** Seconds spent paused, taken out of the playtime. */
      paused: 0,
      paused_at: -1,
      /** Whether this is the install's first session ever: only then is the time to the first core loop recorded. */
      first: ledger.sessions === 0 ? 1 : 0,
      /** `cells[id]` is a metric's sparse cells: index → count. */
      cells: {},
      /** Milestone bits reached this session, by metric id. */
      reached: {},
      last_node: -1,
      return_node: -1,
      outcome: -1,
      inputs: 0,
      fps: [],
      fps_seen: 0,
      loops_started: 0,
      loops_completed: 0,
      timed_first_loop: 0,
      /** Seconds of this session already sent in a checkpoint. */
      sent: 0,
      /** 1 once a summary of this session has counted it. */
      counted: 0,
    };

    // What the last session left behind.
    if (ledger.open === 1) this._add(CORE.unclean_prev_exit, 0, 1);
    if (ledger.prev_exit_day >= 0) {
      this._add(CORE.return_gap, bucketOf(today - ledger.prev_exit_day, 1), 1);
      if (ledger.prev_exit_node >= 0 && ledger.prev_exit_node < this.catalog.nodes) this.session.return_node = ledger.prev_exit_node;
    }
    // Paired once: a session that does not end cleanly leaves nothing to pair with.
    ledger.prev_exit_day = -1;
    ledger.prev_exit_node = -1;
    ledger.open = 1;

    this.milestone(CORE.core_milestones, MS.BOOT);
  }

  // ── Recording ──────────────────────────────────────────────────────────────

  /** Add to a counter, or to one label of a labeled counter. */
  count(id, amount = 1, label = -1) {
    const metric = this._metric(id);
    if (metric === null || amount <= 0) return;
    if (metric.type === T.COUNTER) {
      this._add(id, 0, amount);
    } else if (metric.type === T.LABELED_COUNTER && label >= 0 && label < metric.labels) {
      this._add(id, label, amount);
    }
  }

  /** Put a value in a histogram: a time in seconds, or a quantity. */
  observe(id, value, label = -1) {
    const metric = this._metric(id);
    if (metric === null || metric.type !== T.HISTOGRAM) return;
    const bucket = bucketOf(value, metric.scale);
    if (metric.labels === 0) {
      this._add(id, bucket, 1);
    } else if (label >= 0 && label < metric.labels) {
      this._add(id, label * HISTOGRAM_BUCKETS + bucket, 1);
    }
  }

  /** Reach a milestone. Reaching it again says nothing new. */
  milestone(id, bit) {
    const metric = this._metric(id);
    if (metric === null || metric.type !== T.MILESTONE || bit < 0 || bit >= metric.bits) return;
    const s = this.session;
    s.reached[id] = setBit(s.reached[id] ?? 0, bit);
    if (id !== CORE.core_milestones) return;
    if (bit === MS.CORE_LOOP_START) {
      s.loops_started += 1;
      this.ledger.loops_started += 1;
      if (s.first === 1 && s.timed_first_loop === 0) {
        s.timed_first_loop = 1;
        this.observe(CORE.time_to_core_loop, this._elapsed());
      }
      if (this.ledger.loops_started >= 2) s.reached[id] = setBit(s.reached[id], MS.SECOND_CORE_LOOP);
    } else if (bit === MS.CORE_LOOP_COMPLETE) {
      s.loops_completed += 1;
      this.ledger.loops_completed += 1;
    }
  }

  /** Arrive at a node: a transition from the last one, and the exit node so far. */
  node(index) {
    const s = this.session;
    if (s === null || index < 0 || index >= this.catalog.nodes) return;
    if (s.last_node >= 0 && s.last_node !== index && this.catalog.pathId !== 0) {
      this._add(this.catalog.pathId, s.last_node * PATH_STRIDE + index, 1);
    }
    s.last_node = index;
  }

  /** Set a sticky trait bit. Only on the install's first day: after it, the traits are what they are. */
  trait(bit) {
    const s = this.session;
    if (s === null || bit < 0 || bit >= this.catalog.traits) return;
    if (s.day !== this.ledger.install_day) return;
    this.ledger.traits = setBit(this.ledger.traits, bit);
  }

  /** Say what kind of session this was, in place of what the core would work out. */
  outcome(cls) {
    if (this.session === null || cls < 0 || cls > O.STUCK) return;
    this.session.outcome = cls;
  }

  /** Note what the session is being played with. */
  input(kind) {
    if (this.session === null || kind < INPUT.KBM || kind > INPUT.TOUCH) return;
    this.session.inputs = setBit(this.session.inputs, kind);
  }

  /** Take a frame-rate sample. The session's median of the most recent ones is what is sent. */
  fps(sample) {
    const s = this.session;
    if (s === null || !(sample > 0)) return;
    const value = Math.min(Math.floor(sample), 1000);
    if (s.fps.length < FPS_SAMPLES) s.fps.push(value);
    else s.fps[s.fps_seen % FPS_SAMPLES] = value;
    s.fps_seen += 1;
  }

  /** The app went to the background: the time until `resume` is not playtime. */
  pause() {
    const s = this.session;
    if (s !== null && s.paused_at < 0) s.paused_at = this.clock();
  }

  resume() {
    const s = this.session;
    if (s === null || s.paused_at < 0) return;
    s.paused += Math.max(0, this.clock() - s.paused_at);
    s.paused_at = -1;
  }

  // ── A session's end ────────────────────────────────────────────────────────

  /**
   * What `end` would send if the session ended now, without ending it: the
   * "What we send" preview. The nonce is the caller's; a preview shows zeros.
   */
  preview(nonce = '0000000000000000') {
    if (this.session === null) return null;
    return this._summary(nonce, true, false, true).summary;
  }

  /**
   * The play so far, as a summary of its own; the session stays open. Returns
   * `{ summary, bytes }`, as `end` does.
   *
   * It carries what was recorded since the last checkpoint and the seconds
   * played since then, and it counts the session if nothing has yet. It says
   * nothing of the session as a whole: `end` does.
   *
   * @param {string} nonce 16 hex digits, the host's to make: one per checkpoint
   */
  checkpoint(nonce) {
    if (this.session === null) return null;
    return this._summary(nonce, false, true, false);
  }

  /**
   * Close the session: its summary, the bytes of it, and the ledger brought up
   * to date. Returns `{ summary, bytes }`.
   *
   * A session that does not end cleanly never gets here: nothing is sent for
   * it, and the next session's start counts it (unclean_prev_exit).
   *
   * @param {string} nonce 16 hex digits, the host's to make and to reuse on a retry
   */
  end(nonce) {
    if (this.session === null) return null;
    const result = this._summary(nonce, true, true, true);
    this.session = null;
    return result;
  }

  /** The ledger and the open session, copied: `restore` puts the core back as it was. */
  snapshot() {
    return structuredClone({ ledger: this.ledger, session: this.session });
  }

  restore(snapshot) {
    const copy = structuredClone(snapshot);
    this.ledger = copy.ledger;
    this.session = copy.session;
  }

  // ── Inside ─────────────────────────────────────────────────────────────────

  _metric(id) {
    if (this.session === null) return null;
    return this.catalog.metrics.get(id) ?? null;
  }

  _add(id, cell, amount) {
    const cells = this.session.cells;
    let own = cells[id];
    if (own === undefined) {
      own = {};
      cells[id] = own;
    }
    own[cell] = (own[cell] ?? 0) + amount;
  }

  /** Whole seconds played so far: since the start, less the time paused. */
  _elapsed() {
    const s = this.session;
    const until = s.paused_at >= 0 ? s.paused_at : this.clock();
    const seconds = Math.floor(until - s.started - s.paused);
    return Math.min(Math.max(seconds, 0), MAX_SESSION_SECONDS);
  }

  /**
   * @param {boolean} clean whether the session is ending cleanly
   * @param {boolean} commit false for a preview: nothing is changed
   * @param {boolean} last true at the session's end, false for a checkpoint
   */
  _summary(nonce, clean, commit, last) {
    const catalog = this.catalog;
    const ledger = this.ledger;
    const s = this.session;
    const duration = this._elapsed();
    // What a checkpoint already sent of this session is not sent again.
    const played = Math.max(duration - s.sent, 0);

    // The core's own cells, worked out at the end. A preview works on copies.
    const cells = commit ? s.cells : structuredClone(s.cells);
    const reached = commit ? s.reached : { ...s.reached };
    const put = (id, cell, amount) => {
      cells[id] ??= {};
      cells[id][cell] = (cells[id][cell] ?? 0) + amount;
    };
    if (s.counted === 0) put(CORE.sessions, 0, 1);
    if (played > 0) put(CORE.playtime_s, 0, played);
    // What is true of the session as a whole is said once, at its end.
    if (last) {
      put(CORE.session_length, bucketOf(duration, catalog.metrics.get(CORE.session_length).scale), 1);
      if (clean) reached[CORE.core_milestones] = setBit(reached[CORE.core_milestones] ?? 0, MS.QUIT_CLEAN);
      if (s.fps.length > 0) {
        const sorted = [...s.fps].sort((a, b) => a - b);
        put(CORE.fps_bucket, bucketOf(sorted[(sorted.length - 1) >> 1], 1), 1);
      }
      if (s.inputs !== 0) {
        let device = INPUT.MIXED;
        if (s.inputs === 1) device = INPUT.KBM;
        else if (s.inputs === 2) device = INPUT.GAMEPAD;
        else if (s.inputs === 4) device = INPUT.TOUCH;
        put(CORE.input_device, device, 1);
      }
      let outcome = s.outcome;
      if (outcome < 0) {
        if (duration < BOUNCE_SECONDS && s.loops_started === 0) outcome = O.BOUNCED;
        else if (s.loops_completed >= DEEP_LOOPS) outcome = O.DEEP;
        else if (s.loops_completed >= 1) outcome = O.PLAYED;
        else outcome = O.EXPLORED;
      }
      put(CORE.session_outcome, outcome, 1);
    }

    let flags = 0;
    if (ledger.last_day !== s.day) flags |= FLAG.FIRST_TODAY;
    if (ledger.last_week !== weekOf(s.day)) flags |= FLAG.FIRST_WEEK;
    if (ledger.last_month !== s.month) flags |= FLAG.FIRST_MONTH;
    if (ledger.sent_any === 0) flags |= FLAG.NEW_INSTALL;

    const records = [];
    for (const id of catalog.ids) {
      const metric = catalog.metrics.get(id);
      const record = this._record(id, metric, cells[id], reached[id] ?? 0, s, last);
      if (record !== null) records.push(record);
    }

    const summary = {
      flags,
      digest: catalog.digest,
      nonce,
      day: s.day,
      age: Math.min(Math.max(s.day - ledger.install_day, 0), MAX_INSTALL_AGE),
      channel: s.dims[0],
      platform: s.dims[1],
      device: s.dims[2],
      lang: s.dims[3],
      traits: ledger.traits,
      records,
    };

    // A kilobyte is the hard cap: over it, the highest metrics are left out until it fits.
    let bytes = encodeSummary(catalog.wire, summary);
    while (bytes.length > MAX_PAYLOAD_BYTES && summary.records.length > 0) {
      summary.records.pop();
      bytes = encodeSummary(catalog.wire, summary);
    }

    if (commit) {
      for (const id of Object.keys(reached)) ledger.ever[id] = orBits(ledger.ever[id] ?? 0, reached[id]);
      ledger.last_day = s.day;
      ledger.last_week = weekOf(s.day);
      ledger.last_month = s.month;
      ledger.sent_any = 1;
      if (s.counted === 0) ledger.sessions += 1;
      ledger.playtime += played;
      if (ledger.last_played_day !== s.day) {
        ledger.days += 1;
        ledger.last_played_day = s.day;
      }
      if (last) {
        ledger.prev_exit_day = s.day;
        ledger.prev_exit_node = s.last_node;
        ledger.open = 0;
      } else {
        // The session goes on, from nothing: what it recorded has been sent.
        s.cells = {};
        s.sent = duration;
        s.counted = 1;
        s.return_node = -1;
      }
    }
    return { summary, bytes };
  }

  /** One metric's record, or null when it has nothing to say. */
  _record(id, metric, cells, reached, s, last) {
    switch (metric.type) {
      case T.COUNTER: {
        const value = cells ? Math.min(cells[0] ?? 0, metric.max) : 0;
        return value > 0 ? { id, value } : null;
      }
      case T.MILESTONE: {
        // Newly reached: the bits this session reached that the install never had.
        const bits = andNotBits(reached, this.ledger.ever[id] ?? 0);
        return bits > 0 ? { id, bits } : null;
      }
      case T.EXIT_NODE:
        return last && s.last_node >= 0 ? { id, node: s.last_node } : null;
      case T.RETURN_NODE:
        return s.return_node >= 0 ? { id, node: s.return_node } : null;
      case T.LABELED_COUNTER:
      case T.OUTCOME:
        return entriesOf(id, cells, metric.max, (cell) => [cell]);
      case T.HISTOGRAM:
        if (metric.labels === 0) return entriesOf(id, cells, metric.max, (cell) => [cell]);
        return entriesOf(id, cells, metric.max, (cell) => [Math.floor(cell / HISTOGRAM_BUCKETS), cell % HISTOGRAM_BUCKETS]);
      case T.PATH:
        return entriesOf(id, cells, metric.max, (cell) => [Math.floor(cell / PATH_STRIDE), cell % PATH_STRIDE]);
      default:
        return null;
    }
  }
}

/** A metric's cells as sorted entries: the keys a cell index stands for, then its count. */
function entriesOf(id, cells, max, keysOf) {
  if (!cells) return null;
  const entries = [];
  const indexes = Object.keys(cells).map(Number).sort((a, b) => a - b);
  for (const cell of indexes) {
    const value = Math.min(cells[cell], max);
    if (value > 0) entries.push([...keysOf(cell), value]);
  }
  return entries.length > 0 ? { id, entries } : null;
}

// Bit sets up to 32 bits, kept as non-negative numbers: JavaScript's bit
// operators are signed, so the top bit is handled by arithmetic. GDScript's
// and Dart's integers need none of this.

function hasBit(bits, bit) {
  return Math.floor(bits / 2 ** bit) % 2 === 1;
}

function setBit(bits, bit) {
  return hasBit(bits, bit) ? bits : bits + 2 ** bit;
}

function orBits(a, b) {
  let out = a;
  for (let bit = 0; bit < 32; bit += 1) {
    if (hasBit(b, bit)) out = setBit(out, bit);
  }
  return out;
}

function andNotBits(a, b) {
  let out = 0;
  for (let bit = 0; bit < 32; bit += 1) {
    if (hasBit(a, bit) && !hasBit(b, bit)) out += 2 ** bit;
  }
  return out;
}
