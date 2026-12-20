/*
 * Purpose: model subtitle hover, delayed gloss requests, and popup content without a DOM.
 * Usage: feed main messages, pointer events, and 50 ms ticks; render popupView(state).
 * Consumes: line/translation/gloss messages and normalized overlay pointer events.
 * Produces: immutable state snapshots plus [message, payload] send tuples.
 * Callers: overlay.js and the Node acceptance suite.
 */

(function expose(root, factory) {
  const api = factory(root);
  if (typeof module !== "undefined") module.exports = api;
  root.PhraseOverlayState = api;
}(typeof globalThis !== "undefined" ? globalThis : this, function makeApi(root) {
  "use strict";

  const defaultCopy = root.PhraseMinerText && root.PhraseMinerText.en
    ? root.PhraseMinerText.en
    : (typeof require === "function" ? require("../text/en.js") : new Proxy({}, { get: () => String() }));

  function words(line) {
    return String(line || "").trim().split(/\s+/).filter(Boolean);
  }

  function initialState() {
    const empty = String();
    return {
      id: null, text: empty, words: [], hovered: -1, visible: false,
      translation: empty, translationError: false, glosses: {}, glossErrors: {},
      entered: false, wordSince: null, glossAsked: false,
    };
  }

  function result(state, send = []) {
    return { state, send };
  }

  function onMain(state, name, data, copy = defaultCopy) {
    const payload = data || {};
    if (name === "line") {
      return result({
        ...initialState(), id: payload.id, text: String(payload.text || ""),
        words: words(payload.text),
      });
    }
    if (payload.id !== state.id) return result(state);
    if (name === "translation") {
      return result({
        ...state,
        translation: String(payload.text || payload.error || copy.unknownTranslationError),
        translationError: Boolean(payload.error),
      });
    }
    if (name === "gloss" && payload.word) {
      return result({
        ...state,
        glosses: { ...state.glosses, [payload.word]: String(payload.text || payload.error || copy.unknownGlossError) },
        glossErrors: { ...state.glossErrors, [payload.word]: Boolean(payload.error) },
      });
    }
    return result(state);
  }

  function onMouse(state, event, now) {
    const ev = event || {};
    if (ev.kind === "enter-subs") {
      if (state.entered || state.id === null) return result(state);
      return result({ ...state, entered: true }, [["enter-subs", { id: state.id }]]);
    }
    if (ev.kind === "word-enter") {
      const index = Number(ev.index);
      if (index < 0 || index >= state.words.length) return result(state);
      const changed = index !== state.hovered;
      const send = [];
      if (!state.entered && state.id !== null) send.push(["enter-subs", { id: state.id }]);
      if (changed) send.push(["hover-word", { id: state.id, index }]);
      return result({
        ...state, entered: true, hovered: index, visible: true,
        wordSince: changed ? now : state.wordSince,
        glossAsked: changed ? false : state.glossAsked,
      }, send);
    }
    if (ev.kind === "enter-popup") return result({ ...state, visible: state.hovered >= 0 });
    if (ev.kind === "leave-subs") {
      return result({ ...state, visible: false, hovered: -1, wordSince: null, glossAsked: false }, [["leave-subs", {}]]);
    }
    if (ev.kind === "click") {
      const index = Number(ev.index);
      if (index < 0 || index >= state.words.length) return result(state);
      return result(state, [["click-word", { id: state.id, index }]]);
    }
    return result(state);
  }

  function onTick(state, now) {
    if (!state.visible || state.hovered < 0 || state.glossAsked || state.wordSince === null ||
        now - state.wordSince < 150) return result(state);
    const word = state.words[state.hovered];
    return result({ ...state, glossAsked: true }, [["gloss-word", { id: state.id, word }]]);
  }

  function popupView(state, copy = defaultCopy) {
    const word = state.hovered >= 0 ? state.words[state.hovered] : "";
    return {
      visible: state.visible,
      words: state.words.map((text, index) => ({ text, hl: index === state.hovered })),
      lineTranslation: state.translation || copy.pending,
      linePending: !state.translation,
      lineError: state.translationError,
      word: {
        text: word, gloss: (word && state.glosses[word]) || copy.pending, rough: true,
        pending: Boolean(word) && !state.glosses[word], error: Boolean(word && state.glossErrors[word]),
      },
    };
  }

  return { initialState, words, onMain, onMouse, onTick, popupView, defaultCopy };
}));
