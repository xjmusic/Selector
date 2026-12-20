import { randomBytes, randomInt } from 'node:crypto';
import { CORE } from './core/contracts/core.mjs';
import { MS as STEP, SignalCore, clientCatalog, monthKey } from './core/sdk/core.mjs';
import { encodeSummary } from './core/wire/encode.mjs';
import { DEVICE_CLASSES, FLAG, OUTCOMES, PLATFORMS, toHex } from './core/wire/format.mjs';
import { channelOf, dayOf, detectHost, deviceClass, languageOf, localWall } from './host.mjs';
import { FolderStore } from './store.mjs';
import { HttpTransport } from './transport.mjs';

/**
 * Signal for a Node or Electron app: the reference core (./core/, a byte copy
 * of this repository's own) with an app around it, and no UI of its own.
 *
 * What it does is small and fixed. Calls add integers to a session in
 * memory. When the session ends, the session is folded into one summary of
 * a few dozen bytes and posted. Nothing is sent, and nothing is written to
 * the disk, until the person has said yes; a no is remembered and never
 * asked again; and the person can see the exact bytes (`previewNextPayload`)
 * and switch it off (`setConsent`).
 *
 * This is the Java desktop client's `SignalClient`, decision for decision:
 * the states, the spool, the request budget, the backoff, the bounded
 * `finish`. It draws nothing: the app puts up the question and the privacy
 * panel, with `needsConsent`, `consentMode` and `copy`. It has no pulse,
 * review request or feedback form.
 *
 * Failure is silent: an app is never slowed, stopped or told about any of it.
 * No method throws. One that fails inside turns the client off for the rest
 * of the run.
 *
 * The states (README §7.1):
 *
 *     DISABLED          consent mode off, a kill switch, no key, or no store
 *     AWAITING_CONSENT  recording in memory only; a yes sends this session, a no discards it
 *     ACTIVE            recording, and sending when a session ends
 *     PAUSED            the person said no, or switched sharing off
 *     KILLED            the platform answered 410: silent until its Retry-After, or the next build
 */
export const STATE = Object.freeze({
  DISABLED: 'DISABLED',
  AWAITING_CONSENT: 'AWAITING_CONSENT',
  ACTIVE: 'ACTIVE',
  PAUSED: 'PAUSED',
  KILLED: 'KILLED',
});

export const DEFAULT_ENDPOINT = 'https://in.signal.outright.io';
/** Requests in a local day, the probe among them (README §7.1). */
export const REQUESTS_PER_DAY = 8;
/** The quit bound: `await client.finish(QUIT_BOUND_MS)` before the app quits. */
export const QUIT_BOUND_MS = 1000;
export const BACKOFF_MIN_S = 5;
export const BACKOFF_MAX_S = 300;
export const IDLE_FLUSH_S = 600;
/** The least time between two checkpoints of one session (README §7.1, the menu). */
export const CHECKPOINT_GAP_S = 300;
/** Requests of the day's budget a checkpoint leaves for the session's end and a retry. */
export const CHECKPOINT_RESERVE = 2;
export const KEPT_SENT = 5;
/** The least a 410 silences the client for, whatever its Retry-After says. */
export const KILL_MIN_S = 3600;

const FLAG_WORDS = [
  [FLAG.FIRST_TODAY, 'first today'],
  [FLAG.FIRST_WEEK, 'first this week'],
  [FLAG.FIRST_MONTH, 'first this month'],
  [FLAG.NEW_INSTALL, 'new install'],
];

const whole = (value) => Number.isInteger(value);
const num = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const plain = (value) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {});
const list = (value) => (Array.isArray(value) ? value : []);
const spaced = (name) => String(name).replace(/_/g, ' ');
const hasBit = (bits, bit) => Math.floor(bits / 2 ** bit) % 2 === 1;

function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export class SignalClient {
  #catalog = null;
  /** The catalog as the core holds it: counts, not names. Null when the catalog could not be read. */
  #compiled = null;
  #key = '';
  #endpoint = DEFAULT_ENDPOINT;
  #build = 'dev';
  #store = null;
  #transport = null;
  #host = null;
  #clock = null;
  #wall = null;
  #random = null;
  #setTimer = null;
  #listeners = new Set();

  #state = STATE.DISABLED;
  #core = null;
  #stored = {};
  #spool = [];
  #dims = [0, 0, 0, 0];
  #started = false;
  /** The one request on its way, as a promise that never rejects; null when there is none. */
  #inFlight = null;
  #firstInput = false;
  /** The session's completed loops and the time at its last checkpoint. */
  #cutLoops = 0;
  #cutAt = 0;
  #backoffS = 0;
  #probe = null;

  /**
   * @param {object} options
   * @param {object} options.catalog    the generated catalog: `CATALOG` of what `signal gen --js` writes
   * @param {string} options.key        the stream's public key
   * @param {string} [options.endpoint] the ingest; `DEFAULT_ENDPOINT` when not said
   * @param {string} [options.build]    the app's version: a 410 silences the client until a new one
   * @param {string} [options.folder]   where the answer, the ledger and the spool are kept, as two files
   * @param {object} [options.store]    a store in place of the folder (./store.mjs says what one is)
   * @param {object} [options.transport] how a summary leaves; an `HttpTransport` when not said
   * @param {object} [options.host]     the computer and the build, from `detectHost`; detected at start when not said
   * @param {() => number} [options.clock] seconds, monotonic; the process's own when not said
   * @param {() => { unix: number, year: number, month: number, day: number }} [options.wall]
   *        the wall clock and the local date; `localWall()` when not said
   * @param {{ bytes: (n: number) => Uint8Array, below: (n: number) => number }} [options.random]
   *        a nonce's bytes and the backoff's jitter; node:crypto when not said
   * @param {(run: () => void, ms: number) => (() => void)} [options.setTimer]
   *        runs `run` after `ms` and returns what cancels it: the bound `finish` waits by
   */
  constructor(options) {
    try {
      const { catalog, key, endpoint, build, folder, store, transport, host, clock, wall, random, setTimer } = options ?? {};
      this.#catalog = catalog ?? null;
      this.#key = key === undefined || key === null ? '' : String(key);
      this.#endpoint = endpoint === undefined || endpoint === null ? DEFAULT_ENDPOINT : String(endpoint).replace(/\/+$/, '');
      this.#build = build === undefined || build === null ? 'dev' : String(build);
      this.#store = store ?? (folder ? new FolderStore(folder) : null);
      this.#transport = transport ?? new HttpTransport();
      this.#host = host ?? null;
      this.#clock = clock ?? (() => performance.now() / 1000);
      this.#wall = wall ?? localWall();
      this.#random = random ?? { bytes: (n) => randomBytes(n), below: (n) => randomInt(n) };
      this.#setTimer = setTimer ?? ((run, ms) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      });
      this.#compiled = clientCatalog(catalog);
    } catch {
      // A catalog that is not one: the client stays off.
      this.#compiled = null;
    }
  }

  // ── What the app reads ─────────────────────────────────────────────────────

  get catalog() {
    return this.#catalog;
  }

  get key() {
    return this.#key;
  }

  get endpoint() {
    return this.#endpoint;
  }

  get build() {
    return this.#build;
  }

  /** One of `STATE`. */
  state() {
    return this.#state;
  }

  /** Whether summaries are being sent. */
  hasConsent() {
    return this.#state === STATE.ACTIVE;
  }

  /** Whether the person has yet to be asked (opt-in) or told (notice and opt-out). */
  needsConsent() {
    return this.#state === STATE.AWAITING_CONSENT || (this.#state === STATE.ACTIVE && this.#stored.consent === undefined);
  }

  /** `opt_in`, `notice_and_opt_out` or `off`: what the catalog's consent.yaml says. */
  consentMode() {
    const mode = plain(this.#catalog?.consent).mode;
    return typeof mode === 'string' ? mode : 'opt_in';
  }

  /** The policy link, or null. */
  policyUrl() {
    const url = plain(this.#catalog?.consent).policy_url;
    return typeof url === 'string' ? url : null;
  }

  /** The channel this build counts as, by its catalog name. */
  channel() {
    return list(this.#catalog?.wire?.channels)[this.#dims[0]] ?? '';
  }

  /** What the probe last said this run: `{ status, ok, projected, latest }`, or null when none was made. */
  lastProbe() {
    return this.#probe === null ? null : { ...this.#probe };
  }

  /** Called with nothing whenever the state, the preview or what was sent changes. */
  addListener(listener) {
    if (typeof listener === 'function') this.#listeners.add(listener);
  }

  removeListener(listener) {
    this.#listeners.delete(listener);
  }

  // ── Start ──────────────────────────────────────────────────────────────────

  /** Start the client: read what was kept, open a session, ask the probe, send what is waiting. Once: a second call does nothing. */
  start() {
    if (this.#started) return;
    this.#guard(() => {
      this.#started = true;
      if (this.#compiled === null) return;
      const host = this.#hostNow();
      const wire = this.#catalog.wire;
      const tags = String(host.channel ?? '').split('_');
      this.#dims = [
        channelOf(wire.channels, (word) => tags.includes(word)),
        whole(host.platform) && host.platform >= 0 && host.platform < PLATFORMS.length ? host.platform : 0,
        deviceClass(num(host.cores, 1), host.memoryBytes ?? null),
        languageOf(wire.languages, host.locale ?? ''),
      ];
      if (host.killed || this.consentMode() === 'off' || this.#key === '' || this.#store === null) return;
      try {
        this.#store.open();
      } catch {
        // No storage, no client: nothing may be sent that could not be taken back.
        return;
      }
      this.#stored = plain(this.#store.loadState());
      this.#spool = list(this.#store.loadSpool());
      // A 410 silences the client until the platform's Retry-After, or the next build.
      if (this.#stored.kill_build === this.#build && num(this.#stored.kill_until, 0) > this.#unix()) {
        this.#state = STATE.KILLED;
        return;
      }

      let answer = typeof this.#stored.consent === 'string' ? this.#stored.consent : '';
      // A new data category asks again (README §5.4): an answer to an older consent version is no answer.
      if (answer !== '' && num(this.#stored.consent_version, 0) < this.#consentVersion()) answer = '';
      if (answer === 'no') {
        this.#state = STATE.PAUSED;
        return;
      }

      this.#core = new SignalCore(this.#compiled, answer === 'yes' ? this.#stored.ledger : null, this.#clock);
      this.#begin();
      if (answer === 'yes' || this.consentMode() === 'notice_and_opt_out') {
        this.#state = STATE.ACTIVE;
        this.#persist();
      } else {
        this.#state = STATE.AWAITING_CONSENT;
      }
    });
    this.#changed();
    this.#ask();
    this.flush();
  }

  // ── The public API (README §7.4) ───────────────────────────────────────────

  /**
   * The person's answer. Yes sends this session when it ends and remembers
   * the install from here on; no discards the session, and what was waiting,
   * and is never asked again.
   */
  setConsent(yes) {
    this.#guard(() => {
      if (this.#state === STATE.DISABLED || this.#state === STATE.KILLED) return;
      if (yes) {
        if (this.#state === STATE.ACTIVE) return;
        if (this.#core === null) {
          this.#core = new SignalCore(this.#compiled, null, this.#clock);
          this.#begin();
        }
        this.#stored.consent = 'yes';
        this.#stored.consent_version = this.#consentVersion();
        this.#core.count(CORE.consent_events, 1, 0);
        this.#state = STATE.ACTIVE;
        this.#persist();
      } else {
        // One click turns it off: what was gathered is dropped, what was waiting is dropped, and nothing more leaves.
        this.#core = null;
        this.#spool = [];
        this.#store.erase();
        this.#stored = { consent: 'no', consent_version: this.#consentVersion() };
        this.#store.saveState(this.#stored);
        this.#state = STATE.PAUSED;
      }
    });
    this.#changed();
  }

  /** Under notice_and_opt_out: the notice was read and left on. */
  acknowledgeNotice() {
    this.#guard(() => {
      if (this.#state !== STATE.ACTIVE || this.#stored.consent !== undefined) return;
      this.#stored.consent = 'yes';
      this.#stored.consent_version = this.#consentVersion();
      if (this.#recording()) this.#core.count(CORE.consent_events, 1, 0);
      this.#persist();
    });
    this.#changed();
  }

  /** Add to a counter, or to one label of a labeled counter: `count(M.EXPORTS)`, `count(M.FEATURES, 1, L.EXPORT)`. */
  count(metric, amount = 1, label = -1) {
    this.#guard(() => {
      const units = Math.floor(amount);
      if (!this.#recording() || !whole(metric) || !whole(label) || !(units > 0) || !Number.isFinite(units)) return;
      this.#core.count(metric, units, label);
    });
  }

  /** Reach a milestone: `milestone(MS.FIRST_MIX)`, as (metric << 6) | bit. */
  milestone(ms) {
    let atMenu = false;
    this.#guard(() => {
      if (!this.#recording() || !whole(ms) || ms < 0) return;
      const metric = Math.floor(ms / 64);
      const bit = ms % 64;
      this.#core.milestone(metric, bit);
      atMenu = metric === CORE.core_milestones && bit === STEP.MENU;
    });
    if (atMenu) {
      // Back at the menu with a loop played: the play so far is sent, and the session goes on.
      this.#checkpoint();
      // The menu is the third flush trigger: if nothing was sent for ten minutes (README §7.1).
      this.#idleFlush();
    }
  }

  /** Arrive at a node: a screen, a view. */
  node(index) {
    this.#guard(() => {
      if (this.#recording() && whole(index)) this.#core.node(index);
    });
  }

  /** Put a time, in seconds, in a histogram. */
  time(metric, seconds, label = -1) {
    this.observe(metric, seconds, label);
  }

  /** Put a quantity in a histogram. */
  observe(metric, value, label = -1) {
    this.#guard(() => {
      if (!this.#recording() || !whole(metric) || !whole(label) || !Number.isFinite(value)) return;
      this.#core.observe(metric, value, label);
    });
  }

  /** Say what kind of session this was, where the app knows better: one of the catalog's `O`. */
  outcome(cls) {
    this.#guard(() => {
      if (this.#recording() && whole(cls)) this.#core.outcome(cls);
    });
  }

  /** Set a sticky trait bit. Only on the install's first day. */
  setTrait(bit) {
    this.#guard(() => {
      if (this.#recording() && whole(bit)) this.#core.trait(bit);
    });
  }

  /** Note what the session is used with: one of `INPUT`. The first input is a milestone. */
  input(kind) {
    this.#guard(() => {
      if (!this.#recording() || !whole(kind)) return;
      this.#core.input(kind);
      if (!this.#firstInput) {
        this.#firstInput = true;
        this.#core.milestone(CORE.core_milestones, STEP.FIRST_INPUT);
      }
    });
  }

  /** The privacy panel was opened: the settings_opened step of the core ladder. */
  privacyOpened() {
    this.#guard(() => {
      if (this.#recording()) this.#core.milestone(CORE.core_milestones, STEP.SETTINGS_OPENED);
    });
  }

  /** The computer went to sleep, or the app out of use: the time until `resume` is not counted. */
  pause() {
    this.#guard(() => {
      if (this.#recording()) this.#core.pause();
    });
  }

  resume() {
    this.#guard(() => {
      if (this.#recording()) this.#core.resume();
    });
  }

  /** Whole seconds into the open session, or 0. */
  elapsedSeconds() {
    return this.#guard(() => (this.#core !== null && this.#core.active ? this.#core._elapsed() : 0), 0);
  }

  /**
   * What would be sent if the session ended now: `{ hex, bytes, rows }`, the
   * rows as `[name, value]` pairs a person can read. Null when nothing would be.
   */
  previewNextPayload() {
    return this.#guard(() => {
      if (this.#core === null || !this.#core.active) return null;
      const summary = this.#core.preview();
      const bytes = encodeSummary(this.#compiled.wire, summary);
      return { hex: toHex(bytes), bytes: bytes.length, rows: this.#decoded(summary) };
    }, null);
  }

  /** The last few summaries sent, newest first, as hex. */
  lastSent() {
    return list(this.#stored.sent).map(String);
  }

  /** "Reset local stats": the ledger, the spool and the pacing counters go; the person's answer stays. */
  resetLocal() {
    this.#guard(() => {
      if (this.#state === STATE.DISABLED) return;
      // The answer stays, and so does a 410's silence: neither is a statistic.
      const kept = {};
      for (const name of ['consent', 'consent_version', 'kill_until', 'kill_build']) {
        if (this.#stored[name] !== undefined) kept[name] = this.#stored[name];
      }
      this.#spool = [];
      this.#store.erase();
      this.#stored = kept;
      if (this.#state === STATE.ACTIVE || this.#state === STATE.AWAITING_CONSENT) {
        this.#core = new SignalCore(this.#compiled, null, this.#clock);
        this.#begin();
      }
      if (this.#state === STATE.ACTIVE) {
        if (kept.consent !== undefined) this.#persist();
      } else if (this.#state === STATE.PAUSED || this.#state === STATE.KILLED) {
        this.#store.saveState(this.#stored);
      }
    });
    this.#changed();
  }

  /** Send what is waiting. Called for you when a session ends, at start, and at the menu. */
  flush() {
    this.#guard(() => {
      if (this.#state !== STATE.ACTIVE || this.#inFlight !== null || this.#spool.length === 0) return;
      if (this.#unix() < num(this.#stored.next_try, 0) || !this.#budget()) return;
      const bytes = this.#spool[0];
      this.#carry(
        () => this.#transport.post(`${this.#endpoint}/v1/s`, this.#key, 'application/octet-stream', bytes),
        (response) => this.#answered(response, bytes),
      );
    });
  }

  /**
   * End the session, send it, and wait for the answer for at most the bound:
   * `await client.finish(QUIT_BOUND_MS)` before the app quits. The summary is
   * on the disk before this returns its promise, so one the bound cuts off
   * goes at the next start.
   *
   * @param {number} [timeoutMs] the most to wait, in milliseconds
   * @returns {Promise<void>} never rejects
   */
  async finish(timeoutMs = QUIT_BOUND_MS) {
    try {
      this.shutdown();
      if (this.#inFlight === null) return;
      let over = false;
      let release = () => {};
      const bound = new Promise((resolve) => {
        release = resolve;
      });
      const cancel = this.#setTimer(() => {
        over = true;
        release();
      }, Math.max(0, num(timeoutMs, 0)));
      try {
        // One answer can start the next send: wait for the spool to drain, or the bound, whichever is first.
        while (this.#inFlight !== null && !over) await Promise.race([this.#inFlight, bound]);
      } finally {
        if (typeof cancel === 'function') cancel();
      }
    } catch {
      // The app quits all the same.
    }
  }

  /** End the session and start sending it, without waiting. */
  shutdown() {
    let ended = false;
    this.#guard(() => {
      if (this.#core === null || !this.#core.active) return;
      if (this.#state !== STATE.ACTIVE) {
        // Never answered: what was gathered in memory goes with the process, and nothing was ever written.
        this.#core.session = null;
        return;
      }
      this.#spool.push(this.#core.end(this.#nonce()).bytes);
      this.#persist();
      // The session's end is a flush trigger of its own: a backoff from earlier does not hold it.
      this.#stored.next_try = 0;
      ended = true;
    });
    if (ended) this.flush();
  }

  /** Resolves once no request is on its way, however long that takes. For a test, or an app with time to spare. */
  async drained() {
    try {
      while (this.#inFlight !== null) await this.#inFlight;
    } catch {
      // Nothing to wait for.
    }
  }

  /**
   * A line of the standard copy, in the person's language, with the app's
   * name in it: `copy('prompt_title')`.
   */
  copy(key) {
    return this.#guard(() => {
      const locale = String(this.#hostNow().locale ?? 'en').replace(/_/g, '-');
      const copy = plain(this.#catalog?.copy);
      const found = plain(copy[locale])[key] ?? plain(copy[locale.split('-')[0]])[key] ?? plain(copy.en)[key] ?? key;
      return String(found).replaceAll('{GAME}', String(this.#catalog?.name ?? ''));
    }, String(key));
  }

  // ── Inside ─────────────────────────────────────────────────────────────────

  /** Run a part of the client. Whatever it throws stops here, and the client is off from then on. */
  #guard(run, fallback = undefined) {
    try {
      return run();
    } catch {
      this.#state = STATE.DISABLED;
      this.#core = null;
      this.#spool = [];
      return fallback;
    }
  }

  #changed() {
    for (const listener of [...this.#listeners]) {
      try {
        listener();
      } catch {
        // A listener's fault is its own.
      }
    }
  }

  #hostNow() {
    if (this.#host === null) this.#host = detectHost();
    return this.#host;
  }

  #recording() {
    return (this.#state === STATE.ACTIVE || this.#state === STATE.AWAITING_CONSENT) && this.#core !== null && this.#core.active;
  }

  #consentVersion() {
    return num(plain(this.#catalog?.consent).consent_version, 1);
  }

  #unix() {
    return Math.floor(num(this.#wall().unix, 0));
  }

  #day() {
    const { year, month, day } = this.#wall();
    return dayOf(year, month, day);
  }

  #begin() {
    const { year, month, day } = this.#wall();
    this.#core.begin(dayOf(year, month, day), monthKey(year, month), this.#dims);
    this.#firstInput = false;
    this.#cutLoops = 0;
    this.#cutAt = 0;
  }

  #nonce() {
    return toHex(Uint8Array.from(this.#random.bytes(8)).subarray(0, 8)).padEnd(16, '0');
  }

  /** Write what the person agreed to have kept: the answer, the ledger, the pacing counters, the spool. */
  #persist() {
    if (this.#state !== STATE.ACTIVE && this.#state !== STATE.KILLED) return;
    if (this.#core !== null) this.#stored.ledger = structuredClone(this.#core.ledger);
    this.#store.saveState(this.#stored);
    this.#spool = list(this.#store.saveSpool(this.#spool));
  }

  /** The requests made so far this local day. */
  #used() {
    const requests = plain(this.#stored.requests);
    return num(requests.day, -1) === this.#day() ? num(requests.n, 0) : 0;
  }

  /** At most eight requests a local day (README §7.1): past it, what is waiting waits for tomorrow. */
  #budget() {
    const used = this.#used();
    if (used >= REQUESTS_PER_DAY) return false;
    this.#stored.requests = { day: this.#day(), n: used + 1 };
    return true;
  }

  /** Start one request, and hold every other until it is answered. No answer is status 0. */
  #carry(send, then) {
    let sending;
    try {
      sending = Promise.resolve(send());
    } catch {
      sending = Promise.resolve(null);
    }
    const flight = sending.catch(() => null).then((response) => {
      if (this.#inFlight === flight) this.#inFlight = null;
      this.#guard(() => then({ status: num(response?.status, 0), retryAfter: Math.max(0, num(response?.retryAfter, 0)), body: response?.body ?? null }));
    });
    this.#inFlight = flight;
  }

  /**
   * The kill and config probe (README §8.4): is the stream still taking
   * summaries, and does the platform know this catalog? Asked once a local
   * day, at start, and only of an install that is sending: it is a request
   * like any other, so it waits for a yes and takes one of the day's eight.
   * What is waiting is sent when it has answered.
   */
  #ask() {
    this.#guard(() => {
      if (this.#state !== STATE.ACTIVE || this.#inFlight !== null || typeof this.#transport.get !== 'function') return;
      const today = this.#day();
      if (num(this.#stored.probe_day, -1) === today) return;
      if (this.#unix() < num(this.#stored.next_try, 0) || !this.#budget()) return;
      const url = `${this.#endpoint}/v1/k/${encodeURIComponent(this.#key)}?d=${this.#compiled.digest}`;
      this.#carry(() => this.#transport.get(url), (response) => this.#probed(response, today));
    });
  }

  #probed(response, today) {
    const { status, retryAfter } = response;
    const body = plain(response.body);
    this.#probe = {
      status,
      ok: status === 200,
      projected: typeof body.projected === 'boolean' ? body.projected : null,
      latest: typeof body.latest === 'string' ? body.latest : null,
    };
    if (this.#state !== STATE.ACTIVE) return;
    if (status === 410) {
      this.#kill(retryAfter);
    } else {
      // Answered for today, whatever it said of the stream. No answer, or a fault, is asked again at the next start.
      if (status === 200 || status === 404) this.#stored.probe_day = today;
      else if (retryAfter > 0) this.#stored.next_try = Math.max(num(this.#stored.next_try, 0), this.#unix() + retryAfter);
      this.#persist();
    }
    this.#changed();
    this.flush();
  }

  /** Killed: say nothing more until the platform's Retry-After has passed, or a new build ships. */
  #kill(retryAfter) {
    this.#spool = [];
    this.#stored.kill_until = this.#unix() + Math.max(retryAfter, KILL_MIN_S);
    this.#stored.kill_build = this.#build;
    if (this.#core !== null) this.#core.session = null;
    this.#state = STATE.KILLED;
    this.#store.saveState(this.#stored);
    this.#store.saveSpool(this.#spool);
  }

  #answered(response, bytes) {
    // Sharing was switched off while the request was on its way: there is nothing left to keep.
    if (this.#state !== STATE.ACTIVE) return;
    const now = this.#unix();
    const { status, retryAfter } = response;
    let again = false;
    if (status === 204 || status === 400 || status === 413 || status === 422) {
      // Taken, or never going to be: either way it is not sent again.
      if (this.#spool.length > 0 && sameBytes(this.#spool[0], bytes)) this.#spool.shift();
      this.#backoffS = 0;
      this.#stored.last_send = now;
      if (status === 204) this.#stored.sent = [toHex(bytes), ...this.lastSent()].slice(0, KEPT_SENT);
      this.#persist();
      again = true;
    } else if (status === 410) {
      this.#kill(retryAfter);
    } else {
      // No answer, a throttle or a fault: back off 5 s to 5 min with full jitter, or as long as the server says.
      this.#backoffS = Math.min(BACKOFF_MAX_S, Math.max(this.#backoffS * 2, BACKOFF_MIN_S));
      this.#stored.next_try = now + Math.max(retryAfter, num(this.#random.below(this.#backoffS + 1), 0));
      this.#persist();
    }
    this.#changed();
    if (again) this.flush();
  }

  /**
   * At the menu, with a core loop completed since the last one: the play so
   * far is sent as a summary of its own, and the session goes on (README
   * §7.1). So a person whose app never gets to send its end (a quit that
   * outran the send, a machine switched off, a crash) has still been counted,
   * with what they played. The first of a session goes at once; after it, one
   * in five minutes. It never spends the last of the day's requests: those
   * are the end's.
   */
  #checkpoint() {
    let made = false;
    this.#guard(() => {
      if (this.#state !== STATE.ACTIVE || this.#core === null || !this.#core.active) return;
      const session = this.#core.session;
      if (session.loops_completed <= this.#cutLoops) return;
      const now = this.#unix();
      if (session.counted === 1 && now - this.#cutAt < CHECKPOINT_GAP_S) return;
      if (this.#used() + this.#spool.length >= REQUESTS_PER_DAY - CHECKPOINT_RESERVE) return;
      this.#cutLoops = session.loops_completed;
      this.#cutAt = now;
      this.#spool.push(this.#core.checkpoint(this.#nonce()).bytes);
      this.#persist();
      made = true;
    });
    if (made) this.flush();
  }

  /** At the menu, if nothing has been sent for ten minutes: the third and last flush trigger (README §7.1). */
  #idleFlush() {
    const due = this.#guard(() => this.#unix() - num(this.#stored.last_send, 0) > IDLE_FLUSH_S, false);
    if (due) this.flush();
  }

  /** A summary as rows a person can read: what the "What we send" preview shows beside the hex. */
  #decoded(summary) {
    const wire = this.#catalog.wire;
    const nodeName = (index) => (index >= 0 && index < wire.nodes.length ? spaced(wire.nodes[index]) : String(index));
    const labelName = (labels, index) => (index >= 0 && index < labels.length ? spaced(labels[index]) : String(index));
    const flags = FLAG_WORDS.filter(([bit]) => (summary.flags & bit) !== 0).map(([, words]) => words);
    const traits = wire.traits.filter((name, bit) => hasBit(summary.traits, bit)).map(spaced);
    const rows = [
      ['flags', flags.length === 0 ? 'none' : flags.join(', ')],
      ['day', `${summary.day} days since 2026-01-01`],
      ['install age', `${summary.age} days`],
      ['channel', wire.channels[summary.channel] ?? String(summary.channel)],
      ['platform', PLATFORMS[summary.platform] ?? String(summary.platform)],
      ['device class', DEVICE_CLASSES[summary.device] ?? String(summary.device)],
      ['language', wire.languages[summary.lang] ?? String(summary.lang)],
      ['traits', traits.length === 0 ? 'none' : traits.join(', ')],
    ];
    for (const record of summary.records) {
      const metric = wire.metrics.find((entry) => entry.id === record.id);
      const type = metric?.type;
      const labels = type === 'outcome' ? OUTCOMES : (metric?.labels ?? metric?.bits ?? []);
      const entries = record.entries ?? [];
      let parts;
      if (type === 'counter') parts = [String(record.value)];
      else if (type === 'milestone') parts = labels.filter((name, bit) => hasBit(record.bits, bit)).map(spaced);
      else if (type === 'exit_node' || type === 'return_node') parts = [nodeName(record.node)];
      else if (type === 'path') parts = entries.map(([from, to, times]) => `${nodeName(from)} → ${nodeName(to)} ×${times}`);
      else if (type === 'histogram') {
        parts = entries.map((entry) => (entry.length === 3
          ? `${labelName(labels, entry[0])} bucket ${entry[1]} ×${entry[2]}`
          : `bucket ${entry[0]} ×${entry[1]}`));
      } else parts = entries.map(([label, times]) => `${labelName(labels, label)} ×${times}`);
      rows.push([spaced(metric?.name ?? record.id), parts.join(', ')]);
    }
    return rows;
  }
}
