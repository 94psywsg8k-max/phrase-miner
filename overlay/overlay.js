/*
 * Purpose: draw clickable subtitle words and the immediate hover popup in IINA's overlay.
 * Usage: loaded by overlay/index.html after state.js.
 * Consumes: DOM pointer events and main-entry line/translation/gloss messages.
 * Produces: rendered subtitle/popup DOM and normalized messages to plugin/main.js.
 * Callers: IINA's overlay webview and the screenshot bridge.
 */

(function run() {
  "use strict";
  const model = globalThis.PhraseOverlayState;
  let copy = globalThis.PhraseMinerText ? globalThis.PhraseMinerText.en : model.defaultCopy;
  let state = model.initialState();
  let leaveTimer = null;
  let toastTimer = null;
  let renderedLineId = null;
  let subtitleWords = [];
  let popupWords = [];
  const byId = (id) => document.getElementById(id);

  // Undo wireSafe in main.js: backtick and dollar sign travel as private-use characters.
  function receiveText(data) {
    return JSON.parse(JSON.stringify(data).replace(/\uE000/g, "`").replace(/\uE001/g, () => "$"));
  }

  function send(messages) {
    for (const [name, data] of messages) globalThis.iina.postMessage(name, data);
  }

  function update(result) {
    const changed = result.state !== state;
    state = result.state;
    send(result.send);
    if (changed) render();
  }

  function cancelLeave() {
    if (leaveTimer === null) return;
    clearTimeout(leaveTimer);
    leaveTimer = null;
  }

  function leaveNow() {
    cancelLeave();
    update(model.onMouse(state, { kind: "leave-subs" }, Date.now()));
  }

  function scheduleLeave() {
    cancelLeave();
    leaveTimer = setTimeout(leaveNow, 150);
  }

  function wordSpan(item, index, popup = false) {
    const span = document.createElement("span");
    span.textContent = item.text;
    span.className = "word";
    if (!popup) {
      span.dataset.clickable = "";
      span.addEventListener("mouseenter", () => update(model.onMouse(state, { kind: "word-enter", index }, Date.now())));
      span.addEventListener("click", () => update(model.onMouse(state, { kind: "click", index }, Date.now())));
    }
    return span;
  }

  function renderWords(parent, items, popup) {
    const spans = items.map((item, index) => wordSpan(item, index, popup));
    parent.replaceChildren(...spans);
    return spans;
  }

  function setHighlights(spans, items) {
    spans.forEach((span, index) => {
      if (items[index] && items[index].hl) span.classList.add("highlighted");
      else span.classList.remove("highlighted");
    });
  }

  function render() {
    const view = model.popupView(state, copy);
    if (renderedLineId !== state.id) {
      subtitleWords = renderWords(byId("subtitle"), view.words, false);
      popupWords = renderWords(byId("popup-line"), view.words, true);
      renderedLineId = state.id;
    }
    setHighlights(subtitleWords, view.words);
    setHighlights(popupWords, view.words);
    byId("translation").textContent = view.lineTranslation;
    byId("translation").className = `answer${view.linePending ? " pending" : ""}${view.lineError ? " error" : ""}`;
    byId("popup-word").textContent = view.word.text;
    byId("gloss").textContent = view.word.gloss;
    byId("gloss").className = `answer${view.word.pending ? " pending" : ""}${view.word.error ? " error" : ""}`;
    byId("popup").hidden = !view.visible;
    byId("leave-guard").hidden = !view.visible;
  }

  byId("subtitle").addEventListener("mouseenter", () => {
    cancelLeave();
    update(model.onMouse(state, { kind: "enter-subs" }, Date.now()));
  });
  byId("subtitle").addEventListener("mouseleave", scheduleLeave);
  byId("popup").addEventListener("mouseenter", () => {
    cancelLeave();
    update(model.onMouse(state, { kind: "enter-popup" }, Date.now()));
  });
  byId("popup").addEventListener("mouseleave", scheduleLeave);
  // IINA gives the overlay mouse events only over data-clickable elements, and macOS 27 does not
  // deliver the move from a word onto bare video, so mouseleave alone never came. The guard under
  // the subtitle and popup receives that move. A click or scroll on it closes the popup at once.
  for (const name of ["mouseenter", "mousemove"]) {
    byId("leave-guard").addEventListener(name, () => { if (leaveTimer === null) scheduleLeave(); });
  }
  for (const name of ["mousedown", "wheel"]) {
    byId("leave-guard").addEventListener(name, leaveNow, { passive: true });
  }
  globalThis.addEventListener("resize", render);
  globalThis.iina.onMessage("text", (data) => {
    const received = receiveText(data);
    copy = received.copy;
    globalThis.PhraseMinerText.apply(document, received.locale, copy);
    render();
  });
  globalThis.iina.onMessage("toast", (data) => {
    const { title, detail } = receiveText(data);
    byId("toast-title").textContent = title;
    byId("toast-detail").textContent = detail;
    byId("toast").classList.add("shown");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => byId("toast").classList.remove("shown"), 2500);
  });
  for (const name of ["line", "translation", "gloss"]) {
    globalThis.iina.onMessage(name, (data) => update(model.onMain(state, name, receiveText(data), copy)));
  }
  setInterval(() => update(model.onTick(state, Date.now())), 50);
  render();
}());
