/*
 * Purpose: render the learner-specific deck selectors from names cached by main.js.
 * Usage: loaded by preferences.html inside IINA's plugin settings page.
 * Consumes: IINA preferences and learner/deck control changes.
 * Produces: saved learner/deck preferences and an offline deck-loading explanation.
 * Callers: plugin/preferences.html and the Unit 2 acceptance suite.
 */

(function run() {
  "use strict";
  const byId = (id) => document.getElementById(id);
  const learner = byId("learner");
  const decks = [
    { control: byId("deck"), row: byId("deck-ko-row"), key: "deck" },
    { control: byId("deck-de"), row: byId("deck-de-row"), key: "deckDe" },
    { control: byId("deck-en"), row: byId("deck-en-row"), key: "deckEn" },
  ];
  const levels = [
    { control: byId("level-de"), row: byId("level-de-row"), key: "levelDe" },
    { control: byId("level-en"), row: byId("level-en-row"), key: "levelEn" },
  ];
  const levelChoices = [["A1-A2", "levelA1A2"], ["B1-B2", "levelB1B2"], ["C1", "levelC1"]];
  let values = null;

  function localeForLearner() {
    return (learner.value || (values && values.learner)) === "deen-ko" ? "ko" : "en";
  }

  function copyForLearner() {
    const registry = globalThis.PhraseMinerText;
    if (!registry) throw new Error("PhraseMinerText was not loaded before preferences.js");
    return registry[localeForLearner()];
  }

  function option(value, text = value) {
    const item = document.createElement("option");
    item.value = value;
    item.textContent = text;
    return item;
  }

  function availableDecks(raw) {
    if (!raw) return [];
    try {
      const names = JSON.parse(decodeURIComponent(raw));
      return Array.isArray(names) ? names.filter((name) => typeof name === "string") : [];
    } catch {
      return [];
    }
  }

  function fillDeck(control, savedValue, names) {
    const saved = String(savedValue || "");
    const choices = names.map((name) => option(name));
    if (saved && !names.includes(saved)) {
      const label = names.length ? copyForLearner().deckNotInAnki.replace("{deck}", () => saved) : saved;
      choices.push(option(saved, label));
    }
    control.replaceChildren(...choices);
    control.value = saved;
  }

  function renderDecks() {
    const names = availableDecks(values.availableDecks);
    for (const { control, key } of decks) fillDeck(control, values[key], names);
    byId("deck-guidance").hidden = names.length > 0;
  }

  // The list can arrive while this page is open. Redraw only on a change: an unchanged list leaves an open menu alone.
  function watchDeckList() {
    iina.preferences.get("availableDecks", (latest) => {
      if (latest === values.availableDecks) return;
      values.availableDecks = latest;
      renderDecks();
    });
  }

  function renderLearner() {
    const selectedLearner = String(values.learner);
    const germanEnglish = selectedLearner === "deen-ko";
    decks[0].row.hidden = germanEnglish;
    decks[1].row.hidden = !germanEnglish;
    decks[2].row.hidden = !germanEnglish;
    for (const item of levels) {
      item.row.hidden = !germanEnglish;
      item.control.hidden = !germanEnglish;
    }
    const locale = germanEnglish ? "ko" : "en";
    const copy = copyForLearner();
    if (globalThis.PhraseMinerText) globalThis.PhraseMinerText.apply(document, locale, copy);
    if (document.documentElement) document.documentElement.lang = locale;
    byId("learner-label").textContent = copy.preferencesLearning;
    learner.replaceChildren(
      option("ko-en", copy.learnerKorean),
      option("deen-ko", copy.learnerGermanEnglish),
    );
    learner.value = selectedLearner;
    renderDecks();
    byId("deck-guidance").textContent = copy.deckGuidance;
  }

  function initialize(loaded) {
    values = loaded;
    learner.addEventListener("change", () => {
      values.learner = learner.value;
      iina.preferences.set("learner", learner.value);
      renderLearner();
    });
    for (const { control, key } of decks) {
      control.addEventListener("change", () => {
        values[key] = control.value;
        iina.preferences.set(key, control.value);
      });
    }
    for (const { control, key } of levels) {
      const copy = copyForLearner();
      control.replaceChildren(...levelChoices.map(([value, copyKey]) => option(value, copy[copyKey])));
      control.value = String(values[key]);
      control.addEventListener("change", () => iina.preferences.set(key, control.value));
    }
    byId("provider").replaceChildren(option("deepl", copyForLearner().deeplProvider));
    renderLearner();
    setInterval(watchDeckList, 1000);
  }

  const keys = ["learner", "deck", "deckDe", "deckEn", "availableDecks", "levelDe", "levelEn"];
  const loaded = {};
  let remaining = keys.length;
  for (const key of keys) {
    iina.preferences.get(key, (value) => {
      loaded[key] = value;
      remaining -= 1;
      if (remaining === 0) initialize(loaded);
    });
  }
}());
