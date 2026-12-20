/*
 * Purpose: build AnkiConnect v6 payloads and enforce the single note-write path.
 * Usage: use addPhraseNote for every card; payload helpers support reads and setup.
 * Consumes: an AnkiConnect client, note data, model/media state, and response JSON.
 * Produces: validated results, typed errors, and v6 request payloads.
 * Callers: plugin/main.js and Node acceptance tests.
 */

"use strict";

const { defaultLearner, learnerFor } = require("./learner.js");

class NotAnkiConnectError extends Error {
  constructor(url) {
    super(`${url} answers but is not AnkiConnect`);
    this.name = "NotAnkiConnectError";
    this.url = url;
  }
}

class AnkiError extends Error {
  constructor(message, { external = false } = {}) {
    super(String(message));
    this.name = "AnkiError";
    this.duplicate = /duplicate/i.test(String(message));
    this.external = external;
  }
}

function payload(action, params = {}) {
  return { action, version: 6, params };
}

function versionCheck(json, url) {
  if (!json || typeof json !== "object" || json.error !== null ||
      !Number.isInteger(json.result) || json.result < 6) {
    throw new NotAnkiConnectError(url);
  }
  return json.result;
}

function unwrap(json) {
  if (!json || typeof json !== "object" || !("error" in json) || !("result" in json)) {
    throw new AnkiError("AnkiConnect returned an invalid response");
  }
  if (json.error !== null) throw new AnkiError(json.error, { external: true });
  return json.result;
}

function defaultDefinition() {
  return learnerFor(defaultLearner());
}

function createModelPayload(modelName = defaultDefinition().noteType, definition = defaultDefinition()) {
  return payload("createModel", {
    modelName,
    inOrderFields: [...definition.fields],
    css: definition.card.css,
    isCloze: false,
    cardTemplates: [{ Name: "Listen", Front: definition.card.front, Back: definition.card.back }],
  });
}

function storeMediaPayload(name, path) {
  return payload("storeMediaFile", { filename: name, path });
}

function addNotePayload(fields, deck, model, tags) {
  return payload("addNote", {
    note: {
      deckName: deck,
      modelName: model,
      fields,
      options: { allowDuplicate: false, duplicateScope: "deck" },
      tags,
    },
  });
}

function findNotesPayload(query) {
  return payload("findNotes", { query });
}

function deckNamesPayload() {
  return payload("deckNames");
}

function modelFieldNamesPayload(modelName) {
  return payload("modelFieldNames", { modelName });
}

function modelTemplatesPayload(modelName) {
  return payload("modelTemplates", { modelName });
}

function modelStylingPayload(modelName) {
  return payload("modelStyling", { modelName });
}

function pictureFieldAddPayload(modelName) {
  return payload("modelFieldAdd", { modelName, fieldName: "Picture" });
}

function templateUpdates(templates, card) {
  const updates = {};
  for (const [name, template] of Object.entries(templates)) {
    if (!String(template.Back || "").includes("{{Picture}}")) {
      updates[name] = { Front: template.Front, Back: card.back };
    }
  }
  return updates;
}

async function pictureFieldMissing(client, modelName) {
  try {
    const fields = unwrap(await client.request(modelFieldNamesPayload(modelName)));
    if (!Array.isArray(fields)) throw new AnkiError("AnkiConnect modelFieldNames result was not an array");
    return !fields.includes("Picture");
  } catch (error) {
    if (error instanceof AnkiError && /model was not found/i.test(error.message)) return false;
    throw error;
  }
}

async function preparePictureModel(client, modelName, hasPicture, card) {
  const fields = unwrap(await client.request(modelFieldNamesPayload(modelName)));
  if (!Array.isArray(fields)) throw new AnkiError("AnkiConnect modelFieldNames result was not an array");
  if (!hasPicture) return fields.includes("Picture");
  if (!fields.includes("Picture")) unwrap(await client.request(pictureFieldAddPayload(modelName)));

  const templates = unwrap(await client.request(modelTemplatesPayload(modelName)));
  if (!templates || typeof templates !== "object" || Array.isArray(templates)) {
    throw new AnkiError("AnkiConnect modelTemplates result was not an object");
  }
  const updates = templateUpdates(templates, card);
  if (Object.keys(updates).length) {
    unwrap(await client.request(payload("updateModelTemplates", {
      model: { name: modelName, templates: updates },
    })));
  }

  const styling = unwrap(await client.request(modelStylingPayload(modelName)));
  if (!styling || typeof styling.css !== "string") {
    throw new AnkiError("AnkiConnect modelStyling result had no css");
  }
  if (!styling.css.includes(".picture")) {
    unwrap(await client.request(payload("updateModelStyling", {
      model: { name: modelName, css: card.css },
    })));
  }
  return true;
}

async function addPhraseNote(client, note, url) {
  const definition = note && note.definition ? note.definition : defaultDefinition();
  if (!note || !note.fields || typeof note.fields[definition.lineField] !== "string" ||
      !note.fields[definition.lineField].trim()) {
    throw new AnkiError("line missing");
  }
  if (typeof note.fields.Translation !== "string" || !note.fields.Translation.trim()) {
    throw new AnkiError("translation missing");
  }
  versionCheck(await client.request(payload("version")), url);
  const models = unwrap(await client.request(payload("modelNames")));
  if (!Array.isArray(models)) throw new AnkiError("AnkiConnect modelNames result was not an array");
  const modelExists = models.includes(note.model);
  if (!modelExists) unwrap(await client.request(createModelPayload(note.model, definition)));
  if (modelExists && Object.prototype.hasOwnProperty.call(note, "picture")) {
    const supportsPicture = await preparePictureModel(client, note.model, Boolean(note.picture), definition.card);
    if (!supportsPicture) delete note.fields.Picture;
  }
  if (note.audio) unwrap(await client.request(storeMediaPayload(note.audio.name, note.audio.path)));
  if (note.picture) unwrap(await client.request(storeMediaPayload(note.picture.name, note.picture.path)));
  return unwrap(await client.request(addNotePayload(note.fields, note.deck, note.model, note.tags)));
}

module.exports = {
  versionCheck,
  unwrap,
  createModelPayload,
  storeMediaPayload,
  addNotePayload,
  findNotesPayload,
  deckNamesPayload,
  pictureFieldMissing,
  addPhraseNote,
  NotAnkiConnectError,
  AnkiError,
};
