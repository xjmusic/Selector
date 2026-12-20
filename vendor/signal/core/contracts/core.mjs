/**
 * The universal core (README §2.3): the metrics every stream has for free, with
 * the ids, types, labels and bucket scales that never change.
 *
 * Ids 1–15 are the founding document's. 16 is the session outcome class of
 * §3.2, which the document describes and tabulates (CORE rows carry
 * "outcomes") but gave no id; it takes the first of the reserved ids. 17–31
 * stay reserved for the core, and a stream's own metrics start at 32.
 *
 * A metric's `scale` stretches the one histogram scheme (src/wire/buckets.mjs)
 * and is as immutable as its id.
 */

export const CORE_MILESTONES = Object.freeze([
  'boot', 'first_input', 'menu', 'core_loop_start', 'core_loop_complete', 'second_core_loop', 'settings_opened', 'quit_clean',
]);

export const CORE_METRICS = Object.freeze([
  { id: 1, name: 'sessions', type: 'counter', max: 200, about: 'Sessions ended' },
  { id: 2, name: 'playtime_s', type: 'counter', max: 86_400, about: 'Seconds played' },
  { id: 3, name: 'session_length', type: 'histogram', scale: 30, unit: 's', about: 'How long a session lasted' },
  { id: 4, name: 'core_milestones', type: 'milestone', bits: CORE_MILESTONES, about: 'The first-run ladder every stream shares' },
  { id: 5, name: 'time_to_core_loop', type: 'histogram', scale: 2, unit: 's', about: 'First session: seconds from boot to the first core loop' },
  { id: 6, name: 'exit_node', type: 'exit_node', about: 'The last node of the session' },
  { id: 7, name: 'return_from_node', type: 'return_node', about: 'The node the previous session ended on, counted when the player comes back' },
  { id: 8, name: 'return_gap', type: 'histogram', scale: 1, unit: 'd', about: 'Days between the previous session and this one' },
  { id: 9, name: 'unclean_prev_exit', type: 'counter', max: 200, about: 'The previous session did not end cleanly: a crash proxy' },
  { id: 10, name: 'fps_bucket', type: 'histogram', scale: 1, unit: 'fps', about: 'Median frames per second of the session' },
  { id: 11, name: 'input_device', type: 'labeled_counter', labels: ['kbm', 'gamepad', 'touch', 'mixed'], about: 'What the session was played with' },
  { id: 12, name: 'sentiment', type: 'labeled_counter', labels: ['love', 'ok', 'meh', 'skip'], about: 'Answers to the sentiment pulse' },
  { id: 13, name: 'review_flow', type: 'labeled_counter', labels: ['eligible', 'requested', 'store_link_opened', 'ms_succeeded', 'ms_cancelled'], about: 'The store review request, as far as it can be seen' },
  { id: 14, name: 'feedback_sent', type: 'counter', about: 'Feedback forms sent' },
  { id: 15, name: 'consent_events', type: 'labeled_counter', labels: ['enabled', 'disabled_after_enabled'], about: 'Sharing switched on, and switched off again' },
  { id: 16, name: 'session_outcome', type: 'outcome', about: 'What kind of session it was' },
]);

/** The ids by name, for the server and the reference SDK: `CORE.sessions === 1`. */
export const CORE = Object.freeze(Object.fromEntries(CORE_METRICS.map((metric) => [metric.name, metric.id])));

export const FIRST_GAME_METRIC_ID = 32;
export const LAST_GAME_METRIC_ID = 1023;

/** The hard budgets (README §2.1). A stream's budgets.yaml may lower them, never raise them. */
export const BUDGETS = Object.freeze({
  metric_slots: 24,
  labels: 16,
  path_nodes: 32,
  milestones: 32,
  trait_bits: 8,
  channels: 32,
  /** Declared languages, beside `other`. */
  languages: 63,
  payload_typical_bytes: 256,
  payload_max_bytes: 1024,
  requests_per_day: 3,
  requests_per_day_max: 8,
});

/** The wire fields of a core metric: what the digest covers, without the prose. */
export function coreWireMetrics() {
  return CORE_METRICS.map((metric) => wireMetric(metric));
}

/** A metric as its catalog's wire section holds it. */
export function wireMetric(metric) {
  const out = { id: metric.id, name: metric.name, type: metric.type };
  if (metric.labels) out.labels = [...metric.labels];
  if (metric.bits) out.bits = [...metric.bits];
  if (metric.type === 'histogram') out.scale = metric.scale ?? 1;
  if (metric.max !== undefined) out.max = metric.max;
  return out;
}
