/*
 * Purpose: build learner-owned phrase fields and stable source tags.
 * Usage: pass a capture plus edited translation/card values before addPhraseNote.
 * Consumes: capture metadata, optional target/gloss/notes/audio, and translation text.
 * Produces: ordered Anki field objects and phrase-miner tags.
 * Callers: plugin/main.js and Node acceptance tests.
 */

"use strict";

const { defaultLearner, learnerFor } = require("./learner.js");

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sourceTime(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    throw new TypeError("capture start must be a non-negative finite number");
  }
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours) return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

function buildFields({ capture, translation, target, gloss, notes, audioName, lineField }) {
  if (!capture || typeof capture.text !== "string" || typeof capture.title !== "string") {
    throw new TypeError("capture text and title are required");
  }
  if (typeof translation !== "string" || !translation.trim()) throw new TypeError("translation missing");
  const field = lineField || learnerFor(defaultLearner()).lineField;
  return {
    [field]: escapeHtml(capture.text),
    Audio: audioName ? `[sound:${audioName}]` : "",
    Translation: translation,
    Target: escapeHtml(target || ""),
    Gloss: String(gloss || ""),
    Notes: String(notes || ""),
    Source: `${capture.title} · ${sourceTime(capture.start)}`,
  };
}

function buildTags(capture) {
  const slug = String(capture.title).trim().toLowerCase().replace(/\s+/g, "-");
  return ["phrase-miner", `src::${slug}`];
}

module.exports = { buildFields, buildTags };
