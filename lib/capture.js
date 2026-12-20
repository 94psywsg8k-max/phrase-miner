/*
 * Purpose: turn IINA subtitle properties into the exact, timed line being mined.
 * Usage: call makeCapture for the current subtitle and includePrevious on request.
 * Consumes: plain mpv property values and the subtitle-history ring.
 * Produces: immutable-by-convention capture objects used by audio and note modules.
 * Callers: plugin/main.js and Node acceptance tests.
 */

"use strict";

class NoSubtitleError extends Error {
  constructor() {
    super("no subtitle on screen - turn on subtitles");
    this.name = "NoSubtitleError";
  }
}

function cleanSubtitle(text) {
  return String(text || "")
    .replace(/\{[^}]*\}/g, "")
    .replace(/\\[Nn]|[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function finiteNumber(value, name) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a finite number`);
  }
  return value;
}

function makeCapture({ subText, subStart, subEnd, subDelay, path, title }) {
  const text = cleanSubtitle(subText);
  if (!text) throw new NoSubtitleError();

  const delay = finiteNumber(subDelay, "subDelay");
  const start = finiteNumber(subStart, "subStart") + delay;
  const end = finiteNumber(subEnd, "subEnd") + delay;
  if (end < start) throw new RangeError("subEnd must not precede subStart");

  return {
    text,
    start,
    end,
    source: path == null ? "" : String(path),
    title: title == null ? "" : String(title),
    timestamp: start,
  };
}

function includePrevious(capture, history) {
  if (!Array.isArray(history)) throw new TypeError("history must be an array");
  if (Number.isFinite(capture.timestamp) && capture.start < capture.timestamp) return { ...capture };
  const startsWithIncludedLine = history.some((entry) => {
    if (!entry || entry.start !== capture.start) return false;
    const entryText = cleanSubtitle(entry.text);
    return entryText && entryText !== capture.text && capture.text.startsWith(`${entryText} `);
  });
  if (startsWithIncludedLine) return { ...capture };
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const previous = history[index];
    if (!previous || previous.start >= capture.start || cleanSubtitle(previous.text) === capture.text) continue;
    const previousText = cleanSubtitle(previous.text);
    if (!previousText) continue;
    return {
      ...capture,
      text: `${previousText} ${capture.text}`,
      start: finiteNumber(previous.start, "history start"),
    };
  }
  return { ...capture };
}

module.exports = { makeCapture, includePrevious, cleanSubtitle, NoSubtitleError };
