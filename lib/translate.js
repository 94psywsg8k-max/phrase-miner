/*
 * Purpose: provide one translation-provider seam and a shared exact-text LRU cache.
 * Usage: dispatch requests/parsing through configured providers; cache completed text.
 * Consumes: validated config, provider responses, exact source strings, and cache limits.
 * Produces: provider requests/results and bounded cache accessors.
 * Callers: plugin/main.js, overlay/sidebar flows, and Node acceptance tests.
 */

"use strict";

const deepl = require("./deepl.js");
const { ConfigError } = require("./config.js");
const { defaultLanguages } = require("./learner.js");

function providers() {
  return ["deepl"];
}

function providerFor(config) {
  if (!config || config.translateProvider !== "deepl") throw new ConfigError("translateProvider");
  return deepl;
}

function requestFor(config, texts, sourceLanguage = defaultLanguages().source, targetLanguage = defaultLanguages().target) {
  providerFor(config);
  if (typeof config.deeplKey !== "string" || !config.deeplKey.trim()) {
    throw new ConfigError("deeplKey");
  }
  return deepl.translateRequest(config.deeplKey, texts, sourceLanguage, targetLanguage);
}

function parseDetected(config, status, json) {
  providerFor(config);
  return deepl.parseDetectedTranslate(status, json);
}

function parse(config, status, json) {
  providerFor(config);
  return deepl.parseTranslate(status, json);
}

function makeCache(limit) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("cache limit must be a positive integer");
  const values = new Map();
  return {
    get(text) {
      if (!values.has(text)) return undefined;
      const value = values.get(text);
      values.delete(text);
      values.set(text, value);
      return value;
    },
    put(text, value) {
      if (values.has(text)) values.delete(text);
      values.set(text, value);
      if (values.size > limit) values.delete(values.keys().next().value);
    },
  };
}

module.exports = { requestFor, parse, parseDetected, providers, makeCache };
