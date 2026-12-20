/* Apply a selected dictionary to data-text markers in an IINA webview. */
(function expose(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module !== "undefined") module.exports = api;
  const registry = root.PhraseMinerText || (root.PhraseMinerText = {});
  registry.apply = api.applyText;
}(typeof globalThis !== "undefined" ? globalThis : this, function makeApi() {
  "use strict";

  function applyText(document, locale, copy) {
    document.documentElement.lang = locale;
    for (const node of document.querySelectorAll("[data-text]")) {
      const value = copy[node.dataset.text];
      if (typeof value !== "string") throw new Error(`missing interface text: ${node.dataset.text}`);
      node[node.dataset.textAttribute || "textContent"] = value;
    }
  }

  return { applyText };
}));
