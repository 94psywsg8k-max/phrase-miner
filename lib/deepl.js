/*
 * Purpose: express DeepL translation requests and turn responses into loud outcomes.
 * Usage: build with translateRequest, send through IINA HTTP, parse with parseTranslate.
 * Consumes: a configured DeepL key, text arrays, learner-owned language codes, HTTP status, and JSON data.
 * Produces: IINA-ready request data or typed DeepL errors.
 * Callers: translate.js, plugin/main.js, and Node acceptance tests.
 */

"use strict";

const { defaultLanguages } = require("./learner.js");

class DeepLError extends Error {
  constructor(message, { status = null, detail = "" } = {}) {
    super(message);
    this.name = "DeepLError";
    this.status = status;
    this.detail = detail;
  }
}

class DeepLAuthError extends DeepLError {
  constructor() {
    super("DeepL authentication failed (403) - check the key in Preferences");
    this.name = "DeepLAuthError";
  }
}

class DeepLQuotaError extends DeepLError {
  constructor() {
    super("DeepL quota exceeded (456)");
    this.name = "DeepLQuotaError";
  }
}

function endpointFor(key) {
  return String(key).endsWith(":fx")
    ? "https://api-free.deepl.com/v2/translate"
    : "https://api.deepl.com/v2/translate";
}

function translateRequest(key, texts, sourceLanguage = defaultLanguages().source, targetLanguage = defaultLanguages().target) {
  if (!key) throw new DeepLAuthError();
  if (!Array.isArray(texts) || texts.length === 0 || texts.some((text) => typeof text !== "string")) {
    throw new TypeError("texts must be a non-empty string array");
  }
  return {
    url: endpointFor(key),
    headers: {
      Authorization: `DeepL-Auth-Key ${key}`,
      "Content-Type": "application/json",
    },
    body: {
      text: texts,
      ...(sourceLanguage ? { source_lang: sourceLanguage } : {}),
      target_lang: targetLanguage,
    },
  };
}

function parseTranslate(status, json) {
  if (status === 403) throw new DeepLAuthError();
  if (status === 456) throw new DeepLQuotaError();
  if (status !== 200) {
    const detail = json && json.message ? String(json.message) : "";
    throw new DeepLError(`DeepL request failed (${status})${detail ? `: ${detail}` : ""}`, { status, detail });
  }
  if (!json || !Array.isArray(json.translations) ||
      json.translations.some((item) => !item || typeof item.text !== "string")) {
    throw new DeepLError("DeepL returned an invalid translation response");
  }
  return json.translations.map((item) => item.text);
}

function parseDetectedTranslate(status, json) {
  const texts = parseTranslate(status, json);
  const languages = json.translations.map((item) => item.detected_source_language);
  if (languages.some((language) => typeof language !== "string" || !language)) {
    throw new DeepLError("DeepL returned no detected source language");
  }
  return texts.map((text, index) => ({ text, detectedSourceLanguage: languages[index] }));
}

module.exports = {
  endpointFor,
  translateRequest,
  parseTranslate,
  parseDetectedTranslate,
  DeepLError,
  DeepLAuthError,
  DeepLQuotaError,
};
