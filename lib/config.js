/*
 * Purpose: validate the complete IINA preference set without supplying silent defaults.
 * Usage: call loadConfig once; call requireDeepL only when translation is requested.
 * Consumes: preferences whose keys are documented in config.example.json.
 * Produces: a frozen configuration object or a key-specific ConfigError.
 * Callers: plugin/main.js, translate.js, and Node acceptance tests.
 */

"use strict";

class ConfigError extends Error {
  constructor(key) {
    super(`invalid or missing config: ${key}`);
    this.name = "ConfigError";
    this.key = key;
  }
}

const STRING_KEYS = ["learner", "deck", "deckDe", "deckEn", "noteType", "claudeModel", "hotkey", "overlayHotkey"];
const LEVEL_KEYS = ["levelDe", "levelEn"];
const OPTIONAL_STRING_KEYS = ["availableDecks"];
const PATH_KEYS = ["ffmpegPath", "ytdlpPath", "claudePath"];
const BOOL_KEYS = ["resumeAfterAdd", "hoverSubtitles", "pauseOnHover"];
const ALL_KEYS = [
  "deeplKey", "ankiUrl", ...STRING_KEYS, ...LEVEL_KEYS, ...OPTIONAL_STRING_KEYS, ...PATH_KEYS, "audioPadSeconds",
  ...BOOL_KEYS, "translateProvider",
];

function loadConfig(prefs) {
  if (!prefs || typeof prefs !== "object") throw new ConfigError("preferences");
  const values = { ...prefs };
  for (const key of ALL_KEYS) if (!Object.prototype.hasOwnProperty.call(values, key)) throw new ConfigError(key);
  if (typeof values.deeplKey !== "string") throw new ConfigError("deeplKey");
  if (typeof values.ankiUrl !== "string" || !/^https?:\/\/[^\s/]+(?::\d+)?(?:\/.*)?$/i.test(values.ankiUrl)) {
    throw new ConfigError("ankiUrl");
  }
  for (const key of STRING_KEYS) {
    if (typeof values[key] !== "string" || !values[key].trim()) throw new ConfigError(key);
  }
  for (const key of LEVEL_KEYS) {
    if (!["A1-A2", "B1-B2", "C1"].includes(values[key])) throw new ConfigError(key);
  }
  for (const key of OPTIONAL_STRING_KEYS) if (typeof values[key] !== "string") throw new ConfigError(key);
  for (const key of PATH_KEYS) {
    if (typeof values[key] !== "string" || (!values[key].startsWith("/") && !values[key].startsWith("~/"))) {
      throw new ConfigError(key);
    }
  }
  for (const key of BOOL_KEYS) if (typeof values[key] !== "boolean") throw new ConfigError(key);
  if (typeof values.audioPadSeconds !== "number" || !Number.isFinite(values.audioPadSeconds) ||
      values.audioPadSeconds < 0) throw new ConfigError("audioPadSeconds");
  if (values.translateProvider !== "deepl") throw new ConfigError("translateProvider");

  return Object.freeze({
    ...values,
    requireDeepL() {
      if (!values.deeplKey.trim()) throw new ConfigError("deeplKey");
      return values.deeplKey;
    },
  });
}

module.exports = { loadConfig, ConfigError };
