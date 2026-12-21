/*
 * Purpose: render sidebar state and relay explicit UI actions to the IINA main entry.
 * Usage: loaded by sidebar/index.html after state.js.
 * Consumes: DOM events and main-to-sidebar bridge messages.
 * Produces: accessible sidebar UI and sidebar-to-main protocol messages.
 * Callers: IINA's sidebar webview and screenshot bridge.
 */

(function run() {
  "use strict";
  const model = globalThis.PhraseSidebarState;
  let copy = globalThis.PhraseMinerText ? globalThis.PhraseMinerText.en : model.defaultCopy;
  let state = model.initialState();
  let chatPinned = true;
  let activeLanguage = null;
  let setupItems = [];
  const setupNodes = new Map();
  const exitingSetup = new Set();
  const dirtyFields = new Set();
  const byId = (id) => document.getElementById(id);
  const fields = ["translation", "target", "gloss", "notes"];

  // Undo wireSafe in main.js: backtick and dollar sign travel as private-use characters.
  function receiveText(data) {
    return JSON.parse(JSON.stringify(data).replace(/\uE000/g, "`").replace(/\uE001/g, () => "$"));
  }

  function bridge(name, data) {
    if (name === "focus-chat") {
      byId("chat").hidden = false;
      byId("chat-input").focus();
      return;
    }
    globalThis.iina.postMessage(name, data);
  }

  function sendAll(messages) {
    for (const [name, data] of messages) bridge(name, data);
  }

  function askPayload(text) {
    return {
      text,
      translation: state.translation,
      target: state.target,
      gloss: state.gloss,
    };
  }

  function setState(result, forceFields = false) {
    state = result.state;
    sendAll(result.send);
    render(forceFields);
  }

  function receive(name, data) {
    if (name === "text") {
      copy = data.copy;
      globalThis.PhraseMinerText.apply(document, data.locale, copy);
      render();
      return;
    }
    if (name === "setup") {
      setupItems = Array.isArray(data.items) ? data.items : [];
      renderSetup();
      return;
    }
    if (name === "capture") {
      dirtyFields.clear();
      activeLanguage = null;
      byId("language").hidden = true;
      for (const id of ["picture", "picture-error", "notice"]) byId(id).hidden = true;
      byId("picture-space").hidden = false;
    }
    if (name === "language") {
      const changed = Boolean(data.language && activeLanguage !== data.language);
      activeLanguage = data.language || null;
      byId("language").hidden = false;
      byId("language-de").classList[data.language === "de" ? "add" : "remove"]("active");
      byId("language-en").classList[data.language === "en" ? "add" : "remove"]("active");
      if (changed) {
        const empty = String();
        dirtyFields.delete("translation");
        dirtyFields.delete("gloss");
        state = { ...state, translation: empty, gloss: empty, error: empty };
        render(true);
      }
      return;
    }
    if (name === "picture") {
      const picture = byId("picture");
      const error = byId("picture-error");
      byId("picture-space").hidden = data.status === "failed";
      picture.hidden = data.status !== "ok";
      error.hidden = data.status !== "failed";
      if (data.status === "ok") picture.src = data.src;
      if (data.status === "failed") error.textContent = data.error;
      return;
    }
    if (name === "notice") {
      byId("notice").textContent = data.text;
      byId("notice").hidden = false;
      return;
    }
    if (name === "proposal") dirtyFields.clear();
    const result = model.onMessage(state, name, data, copy);
    if (!["capture", "proposal"].includes(name) && dirtyFields.size) {
      const preserved = { ...result.state };
      for (const field of dirtyFields) preserved[field] = state[field];
      result.state = preserved;
    }
    if (["chat", "proposal"].includes(name)) byId("chat").hidden = false;
    setState(result, ["capture", "proposal"].includes(name));
    if (name === "proposal") {
      for (const field of fields) {
        byId(field).classList.remove("proposed");
        void byId(field).offsetWidth;
        byId(field).classList.add("proposed");
      }
    }
  }

  function renderWords() {
    const parent = byId("words");
    parent.replaceChildren();
    state.words.forEach((word, index) => {
      const button = document.createElement("button");
      button.className = index === state.selected ? "word selected" : "word";
      const text = document.createElement("span");
      text.textContent = word;
      const hit = document.createElement("span");
      hit.className = "hit";
      const hitText = state.hintsReady ? `● ${state.hints[index]}` : copy.pending;
      hit.textContent = hitText;
      hit.title = state.hintsReady
        ? copy.hintSeen.replace("{count}", String(state.hints[index])) : copy.hintPending;
      button.append(text, hit);
      button.addEventListener("click", () => {
        dirtyFields.delete("target");
        dirtyFields.delete("gloss");
        state = { ...state, selected: index, target: word, gloss: "" };
        bridge("select-target", { target: word });
        render();
      });
      parent.appendChild(button);
    });
  }

  function renderSetup() {
    const setup = byId("setup");
    const active = new Set(setupItems.map((item) => item.name));
    const reduced = typeof matchMedia !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches;

    function remove(name, line) {
      setup.replaceChildren(...Array.from(setup.children).filter((child) => child !== line));
      if (setupNodes.get(name) === line) setupNodes.delete(name);
      exitingSetup.delete(name);
      if (!state.capture && setup.children.length === 0) setup.hidden = true;
    }

    for (const [name, line] of setupNodes) {
      if (active.has(name) || exitingSetup.has(name)) continue;
      if (reduced) remove(name, line);
      else {
        exitingSetup.add(name);
        line.classList.add("resolved");
        line.addEventListener("animationend", () => remove(name, line), { once: true });
      }
    }
    for (const item of setupItems) {
      let line = setupNodes.get(item.name);
      if (!line) {
        line = document.createElement("li");
        setupNodes.set(item.name, line);
        setup.appendChild(line);
      }
      const itemText = `${item.name} — ${item.action}`;
      line.textContent = itemText;
    }
    setup.hidden = Boolean(state.capture) || (setupItems.length === 0 && setup.children.length === 0);
  }

  function render(forceFields = false) {
    const hasCapture = Boolean(state.capture);
    byId("status").textContent = state.added ? copy.added : copy.captureAction;
    byId("status").className = state.added ? "added" : "";
    byId("empty").hidden = hasCapture;
    byId("card").hidden = !hasCapture;
    renderSetup();
    if (!hasCapture) {
      const message = byId("empty-message");
      message.textContent = state.error || copy.emptyInstruction;
      if (state.error) message.classList.add("error");
      else message.classList.remove("error");
      return;
    }
    renderWords();
    for (const field of fields) {
      if (forceFields || !dirtyFields.has(field)) byId(field).value = state[field];
    }
    const hint = state.hintsReady ? model.unknownHint(state.hints, copy) : { text: copy.pending, tone: "normal" };
    byId("hint").textContent = hint.text;
    byId("hint").className = `hint ${hint.tone}`;
    byId("audio").textContent = state.audio === "ok" ? copy.audioReady : (state.audioError || copy.audioPreparing);
    const canAdd = state.audio === "ok" && Boolean(state.translation.trim());
    byId("add").disabled = !canAdd;
    byId("add-without").hidden = !["failed", "unsupported"].includes(state.audio);
    byId("error").hidden = !state.error;
    byId("error").textContent = state.error;
    const messages = byId("messages");
    messages.replaceChildren(...state.chat.map((message) => {
      const line = document.createElement("p");
      line.className = `chat-${message.kind || "message"}`;
      line.textContent = message.text || "";
      return line;
    }));
    if (chatPinned) messages.scrollTop = messages.scrollHeight;
  }

  for (const field of fields) {
    byId(field).addEventListener("input", (event) => {
      dirtyFields.add(field);
      state = { ...state, [field]: event.target.value };
      render();
    });
  }
  byId("previous").addEventListener("click", () => bridge("include-previous", {}));
  byId("replay").addEventListener("click", () => bridge("replay", {}));
  byId("language-de").addEventListener("click", () => bridge("select-language", { language: "de" }));
  byId("language-en").addEventListener("click", () => bridge("select-language", { language: "en" }));
  byId("add").addEventListener("click", () => setState(model.onKey(state, { key: "Enter" }, copy)));
  byId("add-without").addEventListener("click", () => setState(model.onKey(state, { key: "Enter", metaKey: true, shiftKey: true }, copy)));
  byId("ask").addEventListener("click", () => bridge("focus-chat", {}));
  byId("chat-input").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.value.trim()) {
      bridge("ask", askPayload(event.target.value.trim()));
      event.target.value = "";
    }
  });
  byId("messages").addEventListener("scroll", (event) => {
    const node = event.currentTarget;
    chatPinned = node.scrollHeight - node.scrollTop - node.clientHeight < 8;
  });
  document.addEventListener("keydown", (event) => {
    const inField = ["INPUT", "TEXTAREA"].includes(event.target.tagName);
    if (!inField && event.key === "l" && activeLanguage) {
      event.preventDefault();
      bridge("select-language", { language: activeLanguage === "de" ? "en" : "de" });
      return;
    }
    const result = model.onKey(state, { key: event.key, metaKey: event.metaKey, shiftKey: event.shiftKey, inField }, copy);
    if (result.send.length || result.state !== state) {
      if (!inField && ["ArrowLeft", "ArrowRight", "Backspace"].includes(event.key)) {
        dirtyFields.delete("target");
        dirtyFields.delete("gloss");
      }
      event.preventDefault();
      setState(result);
    }
  });

  for (const name of ["text", "setup", "capture", "language", "picture", "notice", "hints", "translation", "gloss", "audio", "added", "error", "chat", "proposal"]) {
    globalThis.iina.onMessage(name, (data) => receive(name, receiveText(data)));
  }
  // The plugin cannot hide the sidebar after an await; this reply arrives on IINA's main thread.
  globalThis.iina.onMessage("close", (data) => globalThis.iina.postMessage("close", data));
  globalThis.iina.postMessage("ready", {});
  render();
}());
