import { existsSync } from 'node:fs';
import { availableParallelism, cpus, totalmem } from 'node:os';
import { join } from 'node:path';

/**
 * What the client knows of the computer and the build, read once at start,
 * and the decisions that are not arithmetic on a payload: what day it is, and
 * which of the catalog's dimensions this build is.
 *
 * A host is plain data, so a test makes one by hand; `detectHost` reads the
 * real one. Nothing here is an identifier: the device is a class of four,
 * never a model, and the language is the one the computer is set to. The Java
 * client's `SignalHost` and `Rules`.
 *
 *   { platform, cores, memoryBytes, locale, channel, killed }
 */

/** The wire's platform numbers. */
export const PLATFORM = Object.freeze({ UNKNOWN: 0, WINDOWS: 1, MACOS: 2, LINUX: 3, ANDROID: 4, IOS: 5, WEB: 6 });

const DAY_MS = 86_400_000;
const EPOCH_MS = Date.UTC(2026, 0, 1);

/** Whole days from 2026-01-01 to a civil date: the wire's day number. */
export function dayOf(year, month, day) {
  return Math.round((Date.UTC(year, month - 1, day) - EPOCH_MS) / DAY_MS);
}

/** The device class: four tiers from cores and memory, never a model or a GPU string. From cores alone where memory cannot be read. */
export function deviceClass(cores, memoryBytes = null) {
  if (memoryBytes === null || memoryBytes === undefined) {
    if (cores >= 12) return 3;
    if (cores >= 6) return 2;
    if (cores >= 4) return 1;
    return 0;
  }
  const gb = memoryBytes / 1_073_741_824;
  if (cores >= 12 && gb >= 24) return 3;
  if (cores >= 6 && gb >= 12) return 2;
  if (cores >= 4 && gb >= 6) return 1;
  return 0;
}

/**
 * The catalog's channel for this build: the declared channel with the most
 * words, every one of which is a tag of the build, so `steam_demo` beats
 * `steam`. None matching is the first channel.
 */
export function channelOf(channels, hasTag) {
  let best = 0;
  let bestWords = 0;
  channels.forEach((channel, index) => {
    const words = channel.split('_');
    if (words.every((word) => hasTag(word)) && words.length > bestWords) {
      best = index;
      bestWords = words.length;
    }
  });
  return best;
}

/** The catalog's language index for a locale: its own code, else its language, else `other` (0). */
export function languageOf(languages, locale) {
  const normal = String(locale).replace(/_/g, '-');
  for (const candidate of [normal, normal.split('-')[0]]) {
    const index = languages.indexOf(candidate);
    if (index > 0) return index;
  }
  return 0;
}

/**
 * The wall clock as the client reads it: the Unix time, and the civil date
 * the local day is counted from.
 *
 *   () => ({ unix, year, month, day })
 *
 * `localWall` reads the date in the computer's own time zone, which is what
 * an app runs with. `utcWall` reads it in UTC, for a test.
 */
export function localWall(now = Date.now) {
  return () => {
    const date = new Date(now());
    return { unix: Math.floor(date.getTime() / 1000), year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
  };
}

export function utcWall(now = Date.now) {
  return () => {
    const date = new Date(now());
    return { unix: Math.floor(date.getTime() / 1000), year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
  };
}

/**
 * The switches that turn the client off before it has done anything
 * (README §5.4): a flag, an environment variable, a `signal-disable` file in
 * the machine's or the person's own configuration, and Node's own test
 * runner (`node --test` sets NODE_TEST_CONTEXT for the files it runs), so an
 * app's tests send nothing. A test that wants the client on makes its host by
 * hand.
 *
 * @param {string[]} argv the app's own arguments
 * @param {Record<string, string | undefined>} env
 * @param {(path: string) => boolean} [exists] whether a file is there
 */
export function killSwitch(argv = [], env = {}, exists = existsSync) {
  if (Array.isArray(argv) && argv.includes('--no-telemetry')) return true;
  if (env.SIGNAL_DISABLE === '1' || env.NODE_TEST_CONTEXT) return true;
  const config = [];
  if (env.APPDATA) config.push(env.APPDATA);
  if (env.XDG_CONFIG_HOME) config.push(env.XDG_CONFIG_HOME);
  if (env.HOME) config.push(join(env.HOME, '.config'), join(env.HOME, 'Library', 'Application Support'));
  config.push('/etc');
  for (const dir of config) {
    try {
      if (exists(join(dir, 'signal-disable'))) return true;
    } catch {
      // A folder the app may not look in: nothing there.
    }
  }
  return false;
}

function platformOf(name) {
  if (name === 'win32') return PLATFORM.WINDOWS;
  if (name === 'darwin') return PLATFORM.MACOS;
  if (name === 'linux') return PLATFORM.LINUX;
  return PLATFORM.UNKNOWN;
}

function systemLocale() {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().locale || 'en';
  } catch {
    return 'en';
  }
}

/**
 * The real computer and build. `argv` is where `--no-telemetry` is looked
 * for; `channel` names where this build was got, as the app knows it; `locale`
 * is the language the app runs in (Electron's `app.getLocale()`), the
 * system's when it is not said.
 *
 * @param {{ argv?: string[], env?: Record<string, string | undefined>, channel?: string, locale?: string }} [options]
 */
export function detectHost({ argv = process.argv, env = process.env, channel = '', locale = null } = {}) {
  let cores = 1;
  let memoryBytes = null;
  try {
    cores = typeof availableParallelism === 'function' ? availableParallelism() : cpus().length;
    const total = totalmem();
    memoryBytes = total > 0 ? total : null;
  } catch {
    // A runtime that will not say: the lowest class.
  }
  let killed = true;
  try {
    killed = killSwitch(argv, env);
  } catch {
    // The switches could not be read: the client stays off.
  }
  return {
    platform: platformOf(process.platform),
    cores,
    memoryBytes,
    locale: locale ? String(locale) : systemLocale(),
    channel: String(channel ?? '').trim().toLowerCase(),
    killed,
  };
}
