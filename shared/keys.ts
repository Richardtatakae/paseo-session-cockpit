// Agent metadata keys. They all start with one prefix, "session-cockpit" unless local-config.json
// names another one (`metadataPrefix`). The values are live bindings: `applyKeyPrefix` changes them
// for every module that imports them, so read them when needed, never copy them at load time.

export const DEFAULT_KEY_PREFIX = "session-cockpit";
const PREFIX_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// The grade ("A" | "B" | "C") and a few small flags.
export let GRADE_KEY = DEFAULT_KEY_PREFIX;
// When the session started waiting, written by the server part.
export let WAITING_KEY = DEFAULT_KEY_PREFIX + ".waiting";
// L9: a waiting session parked in "Working" ({ at: ISO time }). Its own top-level key, because a
// metadata write replaces a whole top-level value; the grade must survive.
export let PARK_KEY = DEFAULT_KEY_PREFIX + ".parked";
// Q1: the questions a session is asking right now ({ ids: request ids, since: ISO time }), written
// by the server part. Paseo never shows a pending question to the app any other way.
export let QUESTION_KEY = DEFAULT_KEY_PREFIX + ".question";
// W1: helpers still running after a turn (see client/helpers.ts).
export let HELPERS_KEY = DEFAULT_KEY_PREFIX + ".helpers";
// N2: the short automatic name.
export let SHORTNAME_KEY = DEFAULT_KEY_PREFIX + ".shortname";
// B2: the easy-output switch.
export let EASY_KEY = DEFAULT_KEY_PREFIX + ".easy";
// K2/K4: the session's category picks.
export let CATEGORY_KEY = DEFAULT_KEY_PREFIX + ".category";

export function isKeyPrefix(value: unknown): value is string {
  return typeof value === "string" && PREFIX_PATTERN.test(value);
}

// Sets every key to `prefix` (an invalid prefix falls back to the default).
export function applyKeyPrefix(prefix: string): void {
  const base = isKeyPrefix(prefix) ? prefix : DEFAULT_KEY_PREFIX;
  GRADE_KEY = base;
  WAITING_KEY = base + ".waiting";
  PARK_KEY = base + ".parked";
  QUESTION_KEY = base + ".question";
  HELPERS_KEY = base + ".helpers";
  SHORTNAME_KEY = base + ".shortname";
  EASY_KEY = base + ".easy";
  CATEGORY_KEY = base + ".category";
}
