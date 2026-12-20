/**
 * Signal for a Node or Electron app (Node 22 or newer, ES modules, no
 * dependencies): what an app imports.
 *
 *   import { SignalClient, detectHost, QUIT_BOUND_MS } from './signal/signal.mjs';
 *   import { CATALOG, M, L, MS, N } from './signal-catalog.mjs';   // signal gen --js
 *
 *   const signal = new SignalClient({
 *     catalog: CATALOG,
 *     key: 'my-app.…',
 *     build: version,
 *     folder: join(userData, 'signal'),
 *     host: detectHost({ argv: process.argv, channel }),
 *   });
 *   signal.start();
 *   signal.node(N.EDITOR);
 *   signal.count(M.FEATURES, 1, L.EXPORT);
 *   signal.milestone(MS.CORE_LOOP_START);
 *   await signal.finish(QUIT_BOUND_MS);     // before the app's own quit
 *
 * An app keeps this folder as it is here: `core/` is a byte copy of the
 * reference core the golden fixtures are written from, and
 * test/sdk-node.test.mjs holds it to that.
 */
export {
  BACKOFF_MAX_S,
  BACKOFF_MIN_S,
  CHECKPOINT_GAP_S,
  CHECKPOINT_RESERVE,
  DEFAULT_ENDPOINT,
  IDLE_FLUSH_S,
  KEPT_SENT,
  KILL_MIN_S,
  QUIT_BOUND_MS,
  REQUESTS_PER_DAY,
  STATE,
  SignalClient,
} from './client.mjs';
export { PLATFORM, channelOf, dayOf, detectHost, deviceClass, killSwitch, languageOf, localWall, utcWall } from './host.mjs';
export { FolderStore, MAX_BYTES, MAX_PAYLOADS, MemoryStore, capped, pack, unpack } from './store.mjs';
export { HttpTransport, MAX_RETRY_AFTER_S, retryAfterOf } from './transport.mjs';
/** What a session is used with: `signal.input(INPUT.KBM)`. */
export { INPUT } from './core/sdk/core.mjs';
