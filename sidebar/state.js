/*
 * Purpose: hold the sidebar's pure key map, add rules, capture fields, and i+1 hint.
 * Usage: feed messages and key events; render state and send returned bridge messages.
 * Consumes: main-entry protocol messages and normalized browser key events.
 * Produces: immutable state snapshots plus [message, payload] send tuples.
 * Callers: sidebar.js and Node acceptance tests.
 */

(function expose(root, factory) {
  const api = factory(root);
  if (typeof module !== "undefined") module.exports = api;
  root.PhraseSidebarState = api;
}(typeof globalThis !== "undefined" ? globalThis : this, function makeApi(root) {
  "use strict";

  const defaultCopy = root.PhraseMinerText && root.PhraseMinerText.en
    ? root.PhraseMinerText.en
    : (typeof require === "function" ? require("../text/en.js") : new Proxy({}, { get: () => String() }));

  function initialState() {
    const empty = String();
    return {
      capture: null, words: [], hints: [], hintsReady: false, selected: -1, translation: empty, target: empty,
      gloss: empty, notes: empty, audio: "pending", audioError: empty, error: empty, added: false,
      chat: [], proposal: null,
    };
  }

  function format(template, values) {
    return template.replace(/\{(\w+)\}/g, (match, key) => String(values[key]));
  }

  function unknownHint(hints, copy = defaultCopy) {
    const count = (hints || []).filter((hitCount) => hitCount === 0).length;
    if (count > 1) {
      return { count, tone: "warn", text: format(copy.hintMany, { count }) };
    }
    if (count === 1) return { count, tone: "normal", text: copy.hintOne };
    return { count: 0, tone: "normal", text: copy.hintNone };
  }

  function addPayload(state, withoutAudio) {
    return {
      translation: state.translation, target: state.target, gloss: state.gloss,
      notes: state.notes, withoutAudio,
    };
  }

  function requestAdd(state, withoutAudio, copy) {
    if (!state.translation.trim()) return { state: { ...state, error: copy.translationMissing }, send: [] };
    if (withoutAudio && !["failed", "unsupported"].includes(state.audio)) return { state, send: [] };
    return { state: { ...state, error: String() }, send: [["add", addPayload(state, withoutAudio)]] };
  }

  function onKey(state, event, copy = defaultCopy) {
    const key = event.key;
    if (key === "Enter" && event.metaKey && event.shiftKey) return requestAdd(state, true, copy);
    if (key === "Enter" && event.metaKey) return requestAdd(state, false, copy);
    if (key === "Escape") return { state, send: [["dismiss", {}]] };
    if (event.inField) return { state, send: [] };
    if (key === "ArrowLeft" || key === "ArrowRight") {
      if (!state.words.length) return { state, send: [] };
      let selected = state.selected;
      if (selected < 0) selected = 0;
      else selected = Math.max(0, Math.min(state.words.length - 1, selected + (key === "ArrowRight" ? 1 : -1)));
      const target = state.words[selected];
      return { state: { ...state, selected, target, gloss: "" }, send: [["select-target", { target }]] };
    }
    if (key === "Backspace") return { state: { ...state, selected: -1, target: "", gloss: "" }, send: [] };
    if (key === "r") return { state, send: [["replay", {}]] };
    if (key === "p") return { state, send: [["include-previous", {}]] };
    if (key === "a") return { state, send: [["focus-chat", {}]] };
    if (key === "Enter") return requestAdd(state, false, copy);
    return { state, send: [] };
  }

  function onMessage(state, name, data, copy = defaultCopy) {
    const payload = data || {};
    if (name === "capture") {
      const capture = payload.capture;
      const words = capture && capture.text ? capture.text.split(/\s+/).filter(Boolean) : [];
      const selected = payload.target ? words.indexOf(payload.target) : -1;
      return {
        state: {
          ...initialState(), capture, words, hints: payload.hints || [],
          hintsReady: Array.isArray(payload.hints) && payload.hints.length === words.length,
          selected, target: payload.target || "", audio: "pending",
        },
        send: [],
      };
    }
    if (name === "hints") return { state: { ...state, hints: payload.hints || [], hintsReady: true }, send: [] };
    if (name === "translation") {
      return { state: { ...state, translation: payload.text || state.translation, error: payload.error || "" }, send: [] };
    }
    if (name === "gloss") return { state: { ...state, gloss: payload.text || state.gloss, error: payload.error || "" }, send: [] };
    if (name === "audio") {
      return { state: { ...state, audio: payload.status, audioError: payload.error || "" }, send: [] };
    }
    if (name === "error") return { state: { ...state, error: payload.message || copy.unknownError }, send: [] };
    if (name === "added") return { state: { ...state, added: true, error: String() }, send: [] };
    if (name === "chat") {
      const chat = state.chat.slice();
      if (payload.kind === "delta" && chat.length && chat[chat.length - 1].kind === "assistant") {
        const last = chat[chat.length - 1];
        chat[chat.length - 1] = { ...last, text: last.text + (payload.text || "") };
      } else {
        chat.push({ ...payload, kind: payload.kind === "delta" ? "assistant" : payload.kind });
      }
      return { state: { ...state, chat }, send: [] };
    }
    if (name === "proposal") {
      const target = typeof payload.target === "string" ? payload.target : state.target;
      return {
        state: {
          ...state,
          proposal: payload,
          translation: typeof payload.translation === "string" ? payload.translation : state.translation,
          target,
          selected: state.words.indexOf(target),
          gloss: typeof payload.gloss === "string" ? payload.gloss : state.gloss,
          notes: typeof payload.notes === "string" ? payload.notes : state.notes,
        },
        send: [],
      };
    }
    return { state, send: [] };
  }

  return { initialState, onKey, onMessage, unknownHint, defaultCopy };
}));
