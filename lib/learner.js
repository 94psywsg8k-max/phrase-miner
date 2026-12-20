/*
 * Purpose: define the one learner installed on this Mac and every language-owned setting.
 * Usage: resolve the live learner preference, then derive note type, deck, and DeepL codes here.
 * Consumes: the learner id and validated plugin preferences.
 * Produces: frozen learner metadata or a loud unknown-setting error.
 * Callers: plugin/main.js, Preferences acceptance tests, and later language routing units.
 */

"use strict";

const KOREAN_CARD = require("../card/generated.js");
const PHRASE_CARD = require("../card/phrase-generated.js");

const LEARNERS = Object.freeze({
  "ko-en": Object.freeze({
    id: "ko-en",
    native: Object.freeze({ id: "en", name: "English", deepL: "EN-US" }),
    studied: Object.freeze([
      Object.freeze({ id: "ko", name: "Korean", deepL: "KO", deckSetting: "deck", trackTags: Object.freeze(["ko", "kor"]) }),
    ]),
    noteType: "Korean Phrase",
    noteTypeSetting: "noteType",
    lineField: "Korean",
    fields: Object.freeze(["Korean", "Audio", "Translation", "Target", "Gloss", "Notes", "Source", "Picture"]),
    card: KOREAN_CARD,
  }),
  "deen-ko": Object.freeze({
    id: "deen-ko",
    native: Object.freeze({ id: "ko", name: "Korean", deepL: "KO" }),
    studied: Object.freeze([
      Object.freeze({
        id: "de", name: "German", deepL: "DE", deckSetting: "deckDe", levelSetting: "levelDe",
        trackTags: Object.freeze(["de", "deu", "ger"]),
      }),
      Object.freeze({
        id: "en", name: "English", deepL: "EN", deckSetting: "deckEn", levelSetting: "levelEn",
        trackTags: Object.freeze(["en", "eng"]),
      }),
    ]),
    noteType: "Phrase",
    noteTypeSetting: null,
    lineField: "Line",
    fields: Object.freeze(["Line", "Audio", "Translation", "Target", "Gloss", "Notes", "Source", "Picture"]),
    card: PHRASE_CARD,
    routingError: "card routing is not available",
    pickError: "pick a line language",
  }),
});

function defaultLearner() {
  return "ko-en";
}

function learnerFor(id) {
  const learner = LEARNERS[id];
  if (!learner) {
    const error = new Error(`unknown learner setting "${id}"; choose ko-en or deen-ko`);
    error.code = "unknownLearner";
    error.value = String(id);
    throw error;
  }
  return learner;
}

function noteTypeFor(learner, config) {
  return learner.noteTypeSetting ? config[learner.noteTypeSetting] : learner.noteType;
}

function deckFor(learner, config, language = learner.studied[0]) {
  if (!learner.studied.includes(language)) throw new Error(`language does not belong to learner ${learner.id}`);
  return config[language.deckSetting];
}

function languageFor(learner, id) {
  return learner.studied.find((language) => language.trackTags.includes(id)) || null;
}

function defaultLanguages() {
  const learner = learnerFor(defaultLearner());
  return Object.freeze({ source: learner.studied[0].deepL, target: learner.native.deepL });
}

module.exports = { defaultLearner, learnerFor, noteTypeFor, deckFor, languageFor, defaultLanguages };
