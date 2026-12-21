/*
 * Purpose: connect IINA capture, translation, audio, sidebar, and the one Anki add path.
 * Usage: loaded as the plugin's main entry; all domain logic stays in plugin/lib.
 * Consumes: IINA mpv/sidebar/http/utils APIs and validated plugin preferences.
 * Produces: sidebar messages, replay, audio clips, and user-authorized phrase notes.
 * Callers: IINA and the Node fake-IINA acceptance suite.
 */

"use strict";

const { loadConfig } = require("./lib/config.js");
const { makeCapture, includePrevious, cleanSubtitle } = require("./lib/capture.js");
const { ffmpegArgs, ytdlpArgs, sourceKind, clipName } = require("./lib/audio.js");
const { makePicture } = require("./lib/picture.js");
const { requestFor, parse, parseDetected, makeCache } = require("./lib/translate.js");
const {
  addPhraseNote, deckNamesPayload, findNotesPayload, pictureFieldMissing, unwrap,
} = require("./lib/anki.js");
const { buildFields, buildTags } = require("./lib/note.js");
const { claudeArgs, parseStreamLine, extractProposal, mergeProposal, coachPromptFor } = require("./lib/claude.js");
const { learnerFor, noteTypeFor, deckFor, languageFor } = require("./lib/learner.js");
const { textFor } = require("./text/index.js");
const cardCoachPrompts = require("./prompts/generated.js");

const CONFIG_KEYS = [
  "deeplKey", "ankiUrl", "learner", "deck", "deckDe", "deckEn", "levelDe", "levelEn", "availableDecks",
  "noteType", "ffmpegPath", "ytdlpPath",
  "claudePath", "claudeModel", "audioPadSeconds", "hotkey", "resumeAfterAdd",
  "translateProvider", "hoverSubtitles", "pauseOnHover", "overlayHotkey",
];
const history = [];
const translationCache = makeCache(500);
const translationRequests = new Map();
let config = null;
let learner = null;
// Keep the shell usable when the learner setting itself is invalid so the sidebar can
// explain the valid choices. This is display copy, not a learner/config fallback.
let interfaceText = textFor("en");
let interfaceLocale = "en";
let configError = null;
let availableDecks = [];
let deckRefreshGeneration = 0;
let decksLoaded = false;
let deckRetryRunning = false;
let current = null;
let captureGeneration = 0;
let overlayLine = null;
let overlayLineId = 0;
let watchedSubtitle = null;
let overlayEnabled = false;
let overlayWanted = true;
let nativeSubtitleVisibility = null;
let hoverPaused = false;
let sidebarReady = false;
let captureMenuItem = null;
let overlayMenuItem = null;
const pendingSidebarPosts = [];
const rawPreferences = preferenceValues();

// IINA hands a message to the webview inside a JavaScript template literal, so a backtick or
// "${" anywhere in it breaks the call and the message vanishes without an error. Both characters
// travel as private-use stand-ins; receiveText in sidebar.js and overlay.js turns them back.
function wireSafe(data) {
  return JSON.parse(JSON.stringify(data).replace(/`/g, "\uE000").replace(/\$/g, "\uE001"));
}

function postSidebar(name, data) {
  if (!sidebarReady) {
    pendingSidebarPosts.push([name, data]);
    return;
  }
  iina.sidebar.postMessage(name, wireSafe(data));
}

function flushSidebarPosts() {
  while (pendingSidebarPosts.length) {
    const [name, data] = pendingSidebarPosts.shift();
    iina.sidebar.postMessage(name, wireSafe(data));
  }
}

function postOverlay(name, data) {
  iina.overlay.postMessage(name, wireSafe(data));
}

function textPayload() {
  return { locale: interfaceLocale, copy: interfaceText };
}

function postSidebarText() {
  postSidebar("text", textPayload());
}

function postOverlayText() {
  postOverlay("text", textPayload());
}

function errorText(error) {
  if (error && error.message) return error.message;
  // IINA rejects http calls with a plain {statusCode, reason, data, text} object.
  if (error && typeof error === "object") return error.reason || error.text || interfaceText.noResponse;
  return String(error);
}

function localized(key, values = {}) {
  return interfaceText[key].replace(/\{(\w+)\}/g, (match, name) => String(values[name]));
}

function localizedError(key, values = {}) {
  const error = new Error(localized(key, values));
  error.localized = true;
  return error;
}

// Errors are told apart by name: IINA evaluates a module again for each path that requires it,
// so the class imported here is not always the class the error was made from.
function visibleError(error) {
  const name = error && error.name;
  if (error && error.localized) return error.message;
  if (error && error.code === "unknownLearner") return localized("unknownLearner", { value: error.value });
  if (name === "DeepLAuthError") return interfaceText.deepLAuthFailed;
  if (name === "DeepLQuotaError") return interfaceText.deepLQuotaExceeded;
  if (name === "DeepLError" && error.status !== null) {
    return error.detail
      ? localized("deepLRequestFailedDetail", { status: error.status, detail: error.detail })
      : localized("deepLRequestFailed", { status: error.status });
  }
  if (name === "DeepLError") return interfaceText.deepLServiceFailed;
  if (name === "ConfigError") return localized("invalidConfig", { key: error.key });
  if (name === "NotAnkiConnectError") return localized("notAnkiConnect", { url: error.url });
  if (name === "AnkiError") {
    if (error.duplicate) return interfaceText.duplicate;
    if (error.external) return localized("ankiFailedDetail", { detail: error.message });
    return learner && learner.native.id === "ko" ? interfaceText.ankiFailed : error.message;
  }
  return learner && learner.native.id === "ko" ? interfaceText.operationFailed : errorText(error);
}

function pictureFailureText(error) {
  return localized("pictureFailed", { detail: error || interfaceText.operationFailed });
}

function postError(error, duplicate = false) {
  const message = visibleError(error);
  postSidebar("error", { message, duplicate });
  iina.core.osd(message);
}

function preferenceValues() {
  const values = {};
  for (const key of CONFIG_KEYS) values[key] = iina.preferences.get(key);
  return values;
}

function resolveToolPath(value, fallbackName = "") {
  const resolved = iina.utils.resolvePath(value);
  if (iina.utils.fileInPath(resolved) || !fallbackName) return resolved;
  const fallback = `/usr/local/bin/${fallbackName}`;
  return iina.utils.fileInPath(fallback) ? fallback : resolved;
}

function refreshMenuText() {
  if (captureMenuItem) captureMenuItem.title = interfaceText.captureAction;
  if (overlayMenuItem) overlayMenuItem.title = interfaceText.hoverAction;
}

function refreshSettings() {
  try {
    const preferences = preferenceValues();
    if (preferences.learner === "ko-en") {
      interfaceLocale = "en";
      interfaceText = textFor(interfaceLocale);
    }
    if (preferences.learner === "deen-ko") {
      interfaceLocale = "ko";
      interfaceText = textFor(interfaceLocale);
    }
    const loaded = loadConfig(preferences);
    learner = learnerFor(loaded.learner);
    interfaceLocale = learner.native.id;
    interfaceText = textFor(interfaceLocale);
    config = Object.freeze({
      ...loaded,
      ffmpegPath: resolveToolPath(loaded.ffmpegPath, "ffmpeg"),
      ytdlpPath: resolveToolPath(loaded.ytdlpPath, "yt-dlp"),
      claudePath: resolveToolPath(loaded.claudePath),
    });
    configError = null;
    refreshMenuText();
    return true;
  } catch (error) {
    config = null;
    learner = null;
    configError = error;
    return false;
  }
}

refreshSettings();

function readCapture() {
  return makeCapture({
    subText: iina.mpv.getString("sub-text"),
    subStart: iina.mpv.getNumber("sub-start"),
    subEnd: iina.mpv.getNumber("sub-end"),
    subDelay: iina.mpv.getNumber("sub-delay"),
    path: iina.mpv.getString("path"),
    title: iina.mpv.getString("media-title"),
  });
}

function watchSubtitle() {
  const text = cleanSubtitle(iina.mpv.getString("sub-text"));
  const entry = {
    text,
    start: iina.mpv.getNumber("sub-start") + iina.mpv.getNumber("sub-delay"),
    end: iina.mpv.getNumber("sub-end") + iina.mpv.getNumber("sub-delay"),
  };
  if (watchedSubtitle && watchedSubtitle.text === entry.text && watchedSubtitle.start === entry.start &&
      watchedSubtitle.end === entry.end) return;
  releaseHoverPause();
  watchedSubtitle = entry;
  overlayLine = { id: ++overlayLineId, text: entry.text };
  if (overlayEnabled) postOverlay("line", overlayLine);
  if (!text) return;
  const last = history[history.length - 1];
  if (last && last.text === entry.text && last.start === entry.start && last.end === entry.end) return;
  history.push(entry);
  while (history.length > 5) history.shift();
}

iina.event.on("mpv.sub-text.changed", watchSubtitle);
setInterval(watchSubtitle, 120);

// IINA takes `data` as an object and serializes it itself; a JSON string is dropped silently.
// It also rejects on every non-2xx answer: hand those back as responses, so the status is read.
async function httpPost(url, headers, data) {
  try {
    return await iina.http.post(url, { headers, data });
  } catch (error) {
    if (error && typeof error.statusCode === "number" && error.statusCode > 0) return error;
    throw error;
  }
}

function responseJson(response) {
  return typeof response.text === "string" && response.text
    ? JSON.parse(response.text) : response.data;
}

// IINA rejects with the bare number -1 when the binary does not exist.
async function execTool(tool, args, cwd, onStdout) {
  try {
    return await iina.utils.exec(tool, args, cwd, onStdout);
  } catch (error) {
    if (error === -1) return { status: -1, stdout: "", stderr: localized("toolMissing", { path: tool }) };
    return { status: -2, stdout: "", stderr: visibleError(error) };
  }
}

async function postJson(url, payload) {
  let response;
  try {
    response = await httpPost(url, { "Content-Type": "application/json" }, payload);
  } catch (error) {
    throw localizedError("ankiUnreachable", { url, detail: visibleError(error) });
  }
  let body;
  try {
    body = responseJson(response);
  } catch (error) {
    if (payload.action === "version") return null;
    throw localizedError("invalidJson", { url, detail: visibleError(error) });
  }
  return body;
}

// AnkiConnect accepts one connection per 25 ms tick behind a backlog of 5, so a burst (one
// request per word) loses some with "The network connection was lost". One request at a time.
let ankiQueue = Promise.resolve();

function ankiClient(activeConfig = config) {
  return {
    request(payload) {
      const answer = ankiQueue.then(() => postJson(activeConfig.ankiUrl, payload));
      ankiQueue = answer.catch(() => {}); // the caller gets the error; the queue moves on
      return answer;
    },
  };
}

function learnerSettings(language = null, activeLearner = learner, activeConfig = config) {
  return Object.freeze({
    config: activeConfig,
    learner: activeLearner,
    language,
    deck: language ? deckFor(activeLearner, activeConfig, language) : null,
    noteType: noteTypeFor(activeLearner, activeConfig),
  });
}

function languageFromTrack(activeLearner) {
  if (activeLearner.studied.length === 1) return activeLearner.studied[0];
  // IINA answers null, not "", for a property mpv does not have: a track without a language tag.
  const track = String(iina.mpv.getString("current-tracks/sub/lang") || "").trim().toLowerCase().split(/[-_]/, 1)[0];
  return languageFor(activeLearner, track);
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve, settled: false };
}

function parseSavedDecks(value) {
  if (!value) return [];
  try {
    const names = JSON.parse(decodeURIComponent(value));
    return Array.isArray(names) && names.every((name) => typeof name === "string") ? names : [];
  } catch {
    return [];
  }
}

function toolAvailable(path) {
  return Boolean(iina.utils.fileInPath(path));
}

async function refreshDecksAndSetup(activeConfig = config) {
  if (!activeConfig) return [];
  deckRefreshGeneration += 1;
  const generation = deckRefreshGeneration;
  const items = [];
  if (!activeConfig.deeplKey.trim()) {
    items.push({ name: interfaceText.setupDeepLName, action: interfaceText.setupDeepLAction });
  }
  if (!toolAvailable(activeConfig.ffmpegPath)) {
    items.push({ name: interfaceText.setupFfmpegName, action: interfaceText.setupFfmpegAction });
  }
  if (!toolAvailable(activeConfig.ytdlpPath)) {
    items.push({ name: interfaceText.setupYtdlpName, action: interfaceText.setupYtdlpAction });
  }
  if (!toolAvailable(activeConfig.claudePath)) {
    items.push({ name: interfaceText.setupClaudeName, action: interfaceText.setupClaudeAction });
  }
  let names;
  let connected = false;
  try {
    names = unwrap(await ankiClient(activeConfig).request(deckNamesPayload()));
    if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) {
      throw localizedError("invalidDeckList");
    }
    connected = true;
  } catch (error) {
    names = parseSavedDecks(activeConfig.availableDecks);
    items.unshift({ name: interfaceText.setupAnkiName, action: interfaceText.setupAnkiAction });
  }
  if (generation === deckRefreshGeneration) {
    availableDecks = names;
    // IINA hands a saved string to the Preferences page between bare quotes, so the list is
    // stored without quotes or backslashes; otherwise that page stays blank.
    if (connected) decksLoaded = true;
    if (connected) iina.preferences.set("availableDecks", encodeURIComponent(JSON.stringify(names)));
    postSidebar("setup", { items });
  }
  return names;
}

// Anki may be opened after the video: ask again until the deck list has arrived once.
async function retryDeckList() {
  if (decksLoaded || deckRetryRunning || !sidebarReady || current) return;
  deckRetryRunning = true;
  try {
    const shownLocale = interfaceLocale;
    const usable = refreshSettings();
    if (interfaceLocale !== shownLocale) postSidebarText();
    if (usable) await refreshDecksAndSetup();
  } finally {
    deckRetryRunning = false;
  }
}

setInterval(retryDeckList, 5000);

async function translateUncached(text, settings) {
  const sourceLanguage = settings.language.deepL;
  const targetLanguage = settings.learner.native.deepL;
  const cacheKey = `${sourceLanguage}\u0000${targetLanguage}\u0000${text}`;
  const cached = translationCache.get(cacheKey);
  if (cached !== undefined) return cached;
  let request;
  try {
    request = requestFor(settings.config, [text], sourceLanguage, targetLanguage);
  } catch (error) {
    if (error && error.key === "deeplKey") {
      throw localizedError("missingDeepL");
    }
    throw error;
  }
  let response;
  try {
    response = await httpPost(request.url, request.headers, request.body);
  } catch (error) {
    throw localizedError("deepLFailed", { detail: visibleError(error) });
  }
  let json = null;
  try {
    json = responseJson(response);
  } catch (error) {
    if (response.statusCode === 200) throw localizedError("deepLInvalid", { detail: visibleError(error) });
  }
  const translated = parse(settings.config, response.statusCode, json)[0];
  translationCache.put(cacheKey, translated);
  return translated;
}

async function detectTranslation(text, settings) {
  const targetLanguage = settings.learner.native.deepL;
  const requestKey = `detect\u0000${targetLanguage}\u0000${text}`;
  if (translationRequests.has(requestKey)) return translationRequests.get(requestKey);
  const pending = (async () => {
    let request;
    try {
      request = requestFor(settings.config, [text], null, targetLanguage);
    } catch (error) {
      if (error && error.key === "deeplKey") throw localizedError("missingDeepL");
      throw error;
    }
    let response;
    try {
      response = await httpPost(request.url, request.headers, request.body);
    } catch (error) {
      throw localizedError("deepLFailed", { detail: visibleError(error) });
    }
    let json = null;
    try {
      json = responseJson(response);
    } catch (error) {
      if (response.statusCode === 200) throw localizedError("deepLInvalid", { detail: visibleError(error) });
    }
    const result = parseDetected(settings.config, response.statusCode, json)[0];
    const language = settings.learner.studied.find((item) => item.deepL === result.detectedSourceLanguage) || null;
    if (language) translationCache.put(`${language.deepL}\u0000${targetLanguage}\u0000${text}`, result.text);
    return { ...result, language };
  })();
  translationRequests.set(requestKey, pending);
  try {
    return await pending;
  } finally {
    translationRequests.delete(requestKey);
  }
}

async function translate(text, settings) {
  const requestKey = `${settings.language.deepL}\u0000${settings.learner.native.deepL}\u0000${text}`;
  if (translationRequests.has(requestKey)) return translationRequests.get(requestKey);
  const request = translateUncached(text, settings);
  translationRequests.set(requestKey, request);
  try {
    return await request;
  } finally {
    translationRequests.delete(requestKey);
  }
}

function languageWorkActive(card, generation, languageGeneration) {
  return current === card && generation === captureGeneration && languageGeneration === card.languageGeneration;
}

async function wordHints(capture, generation, settings, card, languageGeneration) {
  const words = capture.text.split(/\s+/).filter(Boolean);
  const client = ankiClient(settings.config);
  try {
    const counts = [];
    for (const word of words) {
      if (!languageWorkActive(card, generation, languageGeneration)) return;
      const stem = word.replace(/[.,!?;:…"'()\[\]{}]/g, "");
      const deck = settings.deck.replace(/"/g, '\\"');
      const query = `deck:"${deck}" \"${settings.learner.lineField}:*${stem}*\"`;
      const ids = unwrap(await client.request(findNotesPayload(query)));
      if (!Array.isArray(ids)) throw new Error("AnkiConnect findNotes result was not an array");
      counts.push(ids.length);
    }
    if (languageWorkActive(card, generation, languageGeneration)) {
      card.hints = counts;
      postSidebar("hints", { hints: counts });
    }
  } catch (error) {
    if (languageWorkActive(card, generation, languageGeneration)) {
      postSidebar("error", { message: localized("hintsUnavailable", { detail: visibleError(error) }) });
    }
  }
}

async function translateCapture(capture, generation, settings, card, languageGeneration) {
  try {
    const text = await translate(capture.text, settings);
    if (languageWorkActive(card, generation, languageGeneration)) {
      card.translation = text;
      postSidebar("translation", { text });
    }
  } catch (error) {
    if (languageWorkActive(card, generation, languageGeneration)) {
      postSidebar("translation", { error: visibleError(error) });
    }
  }
}

async function makeAudio(capture, card, settings) {
  const activeConfig = settings.config;
  const kind = sourceKind(capture.source, iina.mpv.getString("stream-open-filename"));
  if (kind === "unsupported") {
    if (current === card) {
      card.audio = { status: "unsupported" };
      postSidebar("audio", { status: "unsupported", error: interfaceText.noAudio });
    }
    return;
  }
  const name = clipName(capture);
  const path = iina.utils.resolvePath(`@tmp/${name}`);
  const args = kind === "ytdl"
    ? ytdlpArgs(capture.source, capture, path, activeConfig.audioPadSeconds, activeConfig.ffmpegPath)
    : ffmpegArgs(capture, path, activeConfig.audioPadSeconds);
  const tool = kind === "ytdl" ? activeConfig.ytdlpPath : activeConfig.ffmpegPath;
  const result = await execTool(tool, args);
  if (current !== card) return;
  if (!result || result.status !== 0) {
    const detail = String((result && result.stderr) || interfaceText.operationFailed).split(/\r?\n/, 1)[0];
    const toolName = kind === "ytdl" ? "yt-dlp" : "ffmpeg";
    card.audio = { status: "failed" };
    postSidebar("audio", { status: "failed", error: localized("audioFailed", { tool: toolName, detail }) });
    return;
  }
  card.audio = { status: "ok", name, path };
  postSidebar("audio", { status: "ok" });
}

async function postPictureNotice(job, settings) {
  try {
    const missing = await pictureFieldMissing(ankiClient(settings.config), settings.noteType);
    if (current && current.picture === job && missing) {
      postSidebar("notice", { text: interfaceText.fullSyncNotice });
    }
  } catch (error) {
    if (current && current.picture === job) {
      postSidebar("error", { message: localized("pictureCheckUnavailable", { detail: visibleError(error) }) });
    }
  }
}

function makePictureJob(settings) {
  const job = { result: null, promise: null };
  job.promise = makePicture({
    mpv: iina.mpv,
    file: iina.file,
    resolvePath: (path) => iina.utils.resolvePath(path),
    exec: execTool,
    ffmpegPath: settings.config.ffmpegPath,
  }).then((result) => {
    job.result = result;
    if (current && current.picture === job) {
      postSidebar("picture", result.status === "ok"
        ? { status: "ok", src: result.src }
        : { status: "failed", error: pictureFailureText(result.error) });
      if (result.status === "ok") postPictureNotice(job, settings);
    }
    return result;
  });
  return job;
}

function translateTarget(card, generation, languageGeneration) {
  if (!card.settings.language || !card.requestedTarget) return Promise.resolve();
  const requestedTarget = card.requestedTarget;
  return translate(requestedTarget, card.settings).then((text) => {
    if (languageWorkActive(card, generation, languageGeneration) && card.requestedTarget === requestedTarget) {
      card.gloss = text;
      postSidebar("gloss", { text });
    }
  }).catch((error) => {
    if (languageWorkActive(card, generation, languageGeneration) && card.requestedTarget === requestedTarget) {
      postSidebar("gloss", { error: visibleError(error) });
    }
  });
}

function beginLanguageWork(card = current, translateLine = true) {
  const generation = captureGeneration;
  const languageGeneration = card.languageGeneration;
  const lineWork = translateLine
    ? translateCapture(card.capture, generation, card.settings, card, languageGeneration) : Promise.resolve();
  wordHints(card.capture, generation, card.settings, card, languageGeneration);
  card.languageWork = Promise.all([lineWork, translateTarget(card, generation, languageGeneration)]);
  return card.languageWork;
}

function setCardLanguage(card, language, { translateLine = true, announce = true } = {}) {
  if (card.settings.language !== language) card.languageGeneration += 1;
  card.settings = learnerSettings(language, card.settings.learner, card.settings.config);
  card.languageError = null;
  if (announce) postSidebar("language", { language: language.id, required: false });
  if (!card.languageReady.settled) {
    card.languageReady.settled = true;
    card.languageReady.resolve(card.settings);
  }
  beginLanguageWork(card, translateLine);
}

async function detectCardLanguage(card) {
  const generation = captureGeneration;
  try {
    const result = await detectTranslation(card.capture.text, card.settings);
    if (current !== card || generation !== captureGeneration) return;
    if (result.language) setCardLanguage(card, result.language, { translateLine: false });
    card.translation = result.text;
    postSidebar("translation", { text: result.text });
    if (!result.language) postSidebar("language", { language: null, required: true });
  } catch (error) {
    if (current === card && generation === captureGeneration) {
      card.languageError = localizedError("routingUnavailable", { detail: visibleError(error) });
      postSidebar("translation", { error: visibleError(error) });
      postSidebar("language", { language: null, required: true });
    }
  }
}

async function mineThisLine(target = "") {
  iina.mpv.set("pause", true);
  hoverPaused = false;
  sidebarShows += 1;
  iina.sidebar.show();
  refreshSettings();
  postSidebarText();
  if (configError) {
    postError(configError);
    return;
  }
  captureGeneration += 1;
  const generation = captureGeneration;
  let capture;
  try {
    capture = readCapture();
    watchSubtitle();
  } catch (error) {
    current = null;
    postSidebar("capture", { capture: null, hints: [] });
    postError(error && error.name === "NoSubtitleError" ? localizedError("noSubtitle") : error);
    return;
  }
  try {
    const settings = learnerSettings();
    current = {
      capture, hints: [], translation: "", target, requestedTarget: target, gloss: "",
      audio: { status: "pending" }, picture: null, deckRefresh: null,
      chatSessionId: null, chatRunning: false, settings, languageReady: deferred(), languageGeneration: 0,
    };
    postSidebar("capture", { capture, hints: [], target });
    current.picture = makePictureJob(settings);
    makeAudio(capture, current, settings);
    const trackLanguage = languageFromTrack(settings.learner);
    if (trackLanguage) setCardLanguage(current, trackLanguage, { announce: settings.learner.studied.length > 1 });
    else detectCardLanguage(current);
    current.deckRefresh = refreshDecksAndSetup(settings.config);
  } catch (error) {
    current = null;
    postSidebar("capture", { capture: null, hints: [] });
    postError(error);
  }
}

const menuOptions = typeof rawPreferences.hotkey === "string" && rawPreferences.hotkey.trim()
  ? { keyBinding: rawPreferences.hotkey } : {};
captureMenuItem = iina.menu.item(interfaceText.captureAction, () => mineThisLine(), menuOptions);
iina.menu.addItem(captureMenuItem);

function restoreNativeSubtitles() {
  if (nativeSubtitleVisibility === null) return;
  iina.mpv.set("sub-visibility", nativeSubtitleVisibility);
  nativeSubtitleVisibility = null;
}

function releaseHoverPause() {
  if (!hoverPaused) return;
  hoverPaused = false;
  iina.mpv.set("pause", false);
}

function hideNativeSubtitles() {
  if (nativeSubtitleVisibility === null) nativeSubtitleVisibility = iina.mpv.getFlag("sub-visibility");
  iina.mpv.set("sub-visibility", false);
}

function startOverlay() {
  overlayEnabled = true;
  hideNativeSubtitles();
  iina.overlay.show();
  const priorLineId = overlayLine && overlayLine.id;
  watchSubtitle();
  if (overlayLine && overlayLine.id === priorLineId) postOverlay("line", overlayLine);
}

function stopOverlay() {
  overlayEnabled = false;
  releaseHoverPause();
  iina.overlay.hide();
  restoreNativeSubtitles();
}

async function postOverlayTranslation(name, payload, text) {
  refreshSettings();
  postOverlayText();
  if (configError) {
    postOverlay(name, { ...payload, error: visibleError(configError) });
    return;
  }
  const activeLearner = learner;
  const activeConfig = config;
  const learnerId = activeLearner.id;
  if (overlayLine && overlayLine.languageLearnerId !== learnerId) {
    overlayLine.language = null;
    overlayLine.languagePromise = null;
    overlayLine.languageLearnerId = learnerId;
  }
  const line = overlayLine;
  const active = () => overlayLine === line && payload.id === line.id && line.languageLearnerId === learnerId;
  let language = overlayLine && overlayLine.language;
  if (!language) language = languageFromTrack(activeLearner);
  try {
    if (!language && name === "gloss" && overlayLine && overlayLine.languagePromise) {
      language = await overlayLine.languagePromise;
      if (!active()) return;
    }
    if (!language && name === "gloss") return;
    if (!language) {
      const detection = detectTranslation(text, learnerSettings(null, activeLearner, activeConfig));
      if (overlayLine) overlayLine.languagePromise = detection.then((result) => result.language, () => null);
      const detected = await detection;
      if (active()) {
        overlayLine.language = detected.language;
        overlayLine.languageLearnerId = learnerId;
        postOverlay(name, { ...payload, text: detected.text });
      }
      return;
    }
    if (overlayLine && active()) {
      overlayLine.language = language;
      overlayLine.languageLearnerId = learnerId;
    }
    const translated = await translate(text, learnerSettings(language, activeLearner, activeConfig));
    if (active()) {
      postOverlay(name, { ...payload, text: translated });
    }
  } catch (error) {
    if (active()) {
      postOverlay(name, { ...payload, error: visibleError(error) });
    }
  }
}

// Sidebar and overlay pages can only load once the player window exists. The event has already
// passed when the plugin is enabled while a window is open.
function whenWindowLoaded(setUp) {
  if (iina.core.window.loaded) setUp();
  else iina.event.on("iina.window-loaded", setUp);
}

function registerOverlayHandlers() {
  iina.overlay.onMessage("enter-subs", (data) => {
    if (!overlayEnabled || !overlayLine || data.id !== overlayLine.id) return;
    postOverlayTranslation("translation", { id: data.id }, overlayLine.text);
  });
  iina.overlay.onMessage("hover-word", (data) => {
    if (!overlayEnabled || !overlayLine || data.id !== overlayLine.id || !config.pauseOnHover) return;
    if (!iina.mpv.getFlag("pause")) {
      iina.mpv.set("pause", true);
      hoverPaused = true;
    }
  });
  iina.overlay.onMessage("leave-subs", () => {
    releaseHoverPause();
  });
  iina.overlay.onMessage("gloss-word", (data) => {
    if (!overlayEnabled || !overlayLine || data.id !== overlayLine.id || !data.word) return;
    postOverlayTranslation("gloss", { id: data.id, word: String(data.word) }, String(data.word));
  });
  iina.overlay.onMessage("click-word", (data) => {
    watchSubtitle();
    if (!overlayEnabled || !overlayLine || data.id !== overlayLine.id) return;
    const lineWords = overlayLine.text.split(/\s+/).filter(Boolean);
    const target = lineWords[Number(data.index)];
    if (!target) return;
    hoverPaused = false;
    mineThisLine(target);
  });
}

if (config && config.hoverSubtitles) {
  whenWindowLoaded(() => {
    iina.overlay.loadFile("overlay/index.html");
    iina.overlay.setClickable(true);
  });
  // Until its page has loaded, the overlay ignores show, postMessage and onMessage. The event
  // fires for any plugin's overlay, so this body must stay safe to run again.
  iina.event.on("iina.plugin-overlay-loaded", () => {
    registerOverlayHandlers();
    postOverlayText();
    if (overlayWanted) startOverlay();
  });
  iina.event.on("mpv.file-loaded", () => {
    if (overlayEnabled) hideNativeSubtitles();
  });
  iina.event.on("mpv.end-file", () => {
    releaseHoverPause();
    restoreNativeSubtitles();
  });
  iina.event.on("iina.window-will-close", () => {
    releaseHoverPause();
    restoreNativeSubtitles();
  });

  const overlayMenuOptions = { keyBinding: config.overlayHotkey };
  overlayMenuItem = iina.menu.item(interfaceText.hoverAction, () => {
    overlayWanted = !overlayWanted;
    if (overlayWanted) startOverlay();
    else stopOverlay();
  }, overlayMenuOptions);
  iina.menu.addItem(overlayMenuItem);
}

async function onSelectTarget({ target }) {
  if (!current || !target) return;
  const card = current;
  const generation = captureGeneration;
  const languageGeneration = card.languageGeneration;
  const requestedTarget = String(target);
  current.requestedTarget = requestedTarget;
  current.target = requestedTarget;
  current.gloss = "";
  if (!card.settings.language) return;
  try {
    const text = await translate(requestedTarget, card.settings);
    if (languageWorkActive(card, generation, languageGeneration) && card.requestedTarget === requestedTarget) {
      card.gloss = text;
      postSidebar("gloss", { text });
    }
  } catch (error) {
    if (languageWorkActive(card, generation, languageGeneration) && card.requestedTarget === requestedTarget) {
      postSidebar("gloss", { error: visibleError(error) });
    }
  }
}

function onSelectLanguage({ language }) {
  if (!current || current.settings.learner.studied.length < 2) return;
  const selected = languageFor(current.settings.learner, String(language || ""));
  if (!selected) {
    postSidebar("error", { message: interfaceText.pickLanguage });
    return;
  }
  if (current.settings.language === selected) return;
  current.translation = "";
  current.gloss = "";
  setCardLanguage(current, selected);
}

function onIncludePrevious() {
  if (!current) return;
  const original = current;
  const capture = includePrevious(current.capture, history);
  if (capture.text === current.capture.text && capture.start === current.capture.start) return;
  captureGeneration += 1;
  const previousLine = capture.text.slice(0, -(current.capture.text.length)).trim();
  current = {
    capture, previousLine, hints: [], translation: "", target: "", gloss: "",
    audio: { status: "pending" }, picture: original.picture, deckRefresh: original.deckRefresh,
    chatSessionId: null, chatRunning: false,
    settings: original.settings, languageReady: original.languageReady, languageGeneration: 0,
  };
  postSidebar("capture", { capture, hints: [] });
  if (current.picture.result) {
    const result = current.picture.result;
    postSidebar("picture", result.status === "ok"
      ? { status: "ok", src: result.src }
      : { status: "failed", error: pictureFailureText(result.error) });
    if (result.status === "ok") postPictureNotice(current.picture, current.settings);
  }
  makeAudio(capture, current, current.settings);
  if (current.settings.language) {
    if (current.settings.learner.studied.length > 1) {
      postSidebar("language", { language: current.settings.language.id, required: false });
    }
    beginLanguageWork();
  }
  else detectCardLanguage(current);
}

function onReplay() {
  if (!current) return;
  iina.mpv.set("ab-loop-a", current.capture.start);
  iina.mpv.set("ab-loop-b", current.capture.end);
  iina.mpv.set("ab-loop-count", "1");
  iina.mpv.command("seek", [String(current.capture.start), "absolute", "exact"]);
  iina.mpv.set("pause", false);
}

let sidebarShows = 0;

// IINA 1.5.2 aborts when the sidebar is hidden from an http answer's thread (crash report
// 2026-12-21). After an await, the page is asked to close; its reply arrives on the main thread.
function closeCard({ onMainThread }) {
  captureGeneration += 1;
  current = null;
  postSidebar("capture", { capture: null, hints: [] });
  if (onMainThread) iina.sidebar.hide();
  else postSidebar("close", { shown: sidebarShows });
}

// A reply that arrives after the sidebar was shown again (a new line, or an error) is stale.
function onCloseRequest(data) {
  if (current === null && data && data.shown === sidebarShows) iina.sidebar.hide();
}

// The overlay message is larger and stays longer than IINA's own, which is the fallback.
function showOnVideo(title, detail) {
  if (overlayEnabled) postOverlay("toast", { title, detail });
  else iina.core.osd(title);
}

function onDismiss() {
  closeCard({ onMainThread: true });
  iina.mpv.set("pause", false);
}

function firstChatMessage(text, fields) {
  const words = current.capture.text.split(/\s+/).filter(Boolean);
  return JSON.stringify({
    capture: {
      line: current.capture.text,
      previousLine: current.previousLine || null,
      translation: fields.translation,
      target: fields.target,
      gloss: fields.gloss,
      title: current.capture.title,
      timestamp: current.capture.timestamp,
      hints: words.map((word, index) => ({ word, seenInCards: current.hints[index] ?? null })),
    },
    message: text,
  });
}

function postChat(kind, text) {
  postSidebar("chat", { kind, text });
}

function firstFailureDetail(...candidates) {
  for (const candidate of candidates) {
    const detail = String(candidate || "").trim();
    if (detail) return detail;
  }
  return "";
}

function finishClaudeReply(reply, sawResult, nonJson) {
  if (!sawResult) {
    const rawDetail = firstFailureDetail(nonJson.join("\n"));
    postChat("error", rawDetail
      ? localized("claudeFailedDetail", { detail: rawDetail })
      : interfaceText.claudeNoResult);
    return;
  }
  const proposal = extractProposal(reply);
  if (proposal) {
    const merged = mergeProposal(current.capture.text, proposal, interfaceText);
    postSidebar("proposal", merged);
    if (merged.warning) postChat("warning", merged.warning);
    return;
  }
  if (/```phrase-card\b/.test(reply)) postChat("error", interfaceText.claudeUnreadable);
}

async function onAsk(payload) {
  if (!current || !config) return;
  const data = payload || {};
  const userText = String(data.text || "").trim();
  if (!userText) {
    postChat("error", interfaceText.messageMissing);
    return;
  }
  if (current.chatRunning) {
    postChat("error", interfaceText.claudeBusy);
    return;
  }
  if (!current.settings.language) {
    postChat("error", interfaceText.pickLanguage);
    return;
  }
  const generation = captureGeneration;
  const chat = current;
  const sessionId = chat.chatSessionId;
  const fields = {
    translation: typeof data.translation === "string" ? data.translation : chat.translation,
    target: typeof data.target === "string" ? data.target : chat.target,
    gloss: typeof data.gloss === "string" ? data.gloss : chat.gloss,
  };
  const message = sessionId ? userText : firstChatMessage(userText, fields);
  const activeConfig = chat.settings.config;
  const prompt = coachPromptFor(cardCoachPrompts, chat.settings.learner, chat.settings.language, activeConfig);
  const args = claudeArgs(activeConfig, message, prompt, sessionId);
  const cwd = iina.utils.resolvePath("@data/");
  let buffer = "";
  let reply = "";
  let resultText = "";
  let resultError = "";
  let resultFailed = false;
  let sawHook = false;
  let sawResult = false;
  const nonJson = [];

  function active() {
    return current === chat && generation === captureGeneration;
  }

  function acceptLine(line) {
    if (!line || !active()) return;
    const event = parseStreamLine(line);
    if (event.kind === "init") chat.chatSessionId = event.sessionId;
    else if (event.kind === "delta") {
      reply += event.text;
      postChat("delta", event.text);
    } else if (event.kind === "result") {
      sawResult = true;
      resultText = event.text;
      if (event.sessionId) chat.chatSessionId = event.sessionId;
      if (event.isError) {
        resultFailed = true;
        resultError = event.text || "";
      }
    } else if (event.kind === "other" && typeof event.raw === "string") nonJson.push(event.raw);
  }

  function acceptChunk(chunk) {
    sawHook = true;
    buffer += String(chunk || "");
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    for (const line of lines) acceptLine(line);
  }

  chat.chatRunning = true;
  postChat("user", userText);
  const run = await execTool(activeConfig.claudePath, args, cwd, acceptChunk);
  if (!active()) return;
  chat.chatRunning = false;
  if (!sawHook && run && run.stdout) acceptChunk(run.stdout);
  if (buffer) {
    acceptLine(buffer);
    buffer = "";
  }
  if (!run || run.status === -1) {
    postChat("error", localized("claudeMissing", { path: activeConfig.claudePath }));
    return;
  }
  if (resultFailed) {
    const detail = firstFailureDetail(resultError, run.stderr, nonJson.join("\n"));
    postChat("error", detail ? localized("claudeFailedDetail", { detail }) : interfaceText.claudeFailed);
    return;
  }
  if (run.status !== 0) {
    const detail = firstFailureDetail(run.stderr, resultError, nonJson.join("\n"));
    postChat("error", detail ? localized("claudeFailedDetail", { detail }) : interfaceText.claudeFailed);
    return;
  }
  if (!reply && resultText) {
    reply = resultText;
    postChat("delta", resultText);
  }
  finishClaudeReply(resultText || reply, sawResult, nonJson);
}

async function onAdd(data) {
  if (!current || !config) return;
  const card = current;
  const withoutAudio = Boolean(data.withoutAudio);
  if (card.audio.status !== "ok" && !withoutAudio) {
    postSidebar("error", {
      message: card.audio.status === "pending"
        ? interfaceText.audioPending
        : interfaceText.audioUnavailable,
    });
    return;
  }
  if (withoutAudio && !["failed", "unsupported"].includes(card.audio.status)) {
    postSidebar("error", { message: interfaceText.withoutAudioUnavailable });
    return;
  }
  if (card.adding) return;
  const waitedForLanguage = !card.settings.language;
  if (waitedForLanguage && typeof data.target === "string") {
    card.target = data.target;
    card.requestedTarget = data.target;
  }
  card.adding = true;
  const capture = card.capture;
  try {
    await card.languageReady.promise;
    const settings = card.settings;
    if (!settings.language) throw card.languageError || localizedError("pickLanguage");
    if (waitedForLanguage) await card.languageWork;
    const decks = await card.deckRefresh;
    if (decks.length && !decks.includes(settings.deck)) {
      throw localizedError("deckMissing", { deck: settings.deck });
    }
    const pictureResult = await card.picture.promise;
    const picture = pictureResult.status === "ok"
      ? { name: pictureResult.name, path: pictureResult.path } : null;
    const audio = withoutAudio ? null : { name: card.audio.name, path: card.audio.path };
    const fields = buildFields({
      capture,
      translation: waitedForLanguage ? card.translation : String(data.translation || ""),
      target: String(data.target || ""),
      gloss: waitedForLanguage ? card.gloss : String(data.gloss || ""),
      notes: String(data.notes || ""),
      audioName: audio ? audio.name : "",
      lineField: settings.learner.lineField,
    });
    fields.Picture = picture ? `<img src="${picture.name}">` : "";
    const noteId = await addPhraseNote(ankiClient(settings.config), {
      fields, audio, picture, deck: settings.deck, model: settings.noteType, tags: buildTags(capture),
      definition: settings.learner,
    }, settings.config.ankiUrl);
    showOnVideo(localized("cardAdded", { deck: settings.deck }), capture.text);
    if (current === card) {
      postSidebar("added", { noteId });
      closeCard({ onMainThread: false });
      if (settings.config.resumeAfterAdd) iina.mpv.set("pause", false);
    }
  } catch (error) {
    const duplicate = Boolean(error && error.duplicate);
    const message = duplicate ? interfaceText.duplicate : visibleError(error);
    // Once the sidebar shows another line or none, this failure belongs on the video.
    if (current === card) postSidebar("error", { message, duplicate });
    else iina.core.osd(message);
  } finally {
    card.adding = false;
  }
}

// loadFile clears every handler registered before it, so the handlers follow it.
whenWindowLoaded(() => {
  iina.sidebar.loadFile("sidebar/index.html");
  sidebarReady = false;
  iina.sidebar.onMessage("ready", () => {
    sidebarReady = true;
    postSidebarText();
    flushSidebarPosts();
    if (configError) postError(configError);
    else refreshDecksAndSetup();
  });
  iina.sidebar.onMessage("select-target", onSelectTarget);
  iina.sidebar.onMessage("select-language", onSelectLanguage);
  iina.sidebar.onMessage("include-previous", onIncludePrevious);
  iina.sidebar.onMessage("replay", onReplay);
  iina.sidebar.onMessage("dismiss", onDismiss);
  iina.sidebar.onMessage("close", onCloseRequest);
  iina.sidebar.onMessage("ask", onAsk);
  iina.sidebar.onMessage("add", onAdd);
});
