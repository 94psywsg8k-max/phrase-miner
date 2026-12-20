/* Select native-language interface copy for the plugin's main JavaScript context. */
"use strict";

const TEXT = Object.freeze({ en: require("./en.js"), ko: require("./ko.js") });

function textFor(locale) {
  const copy = TEXT[locale];
  if (!copy) throw new Error(`unknown interface locale "${locale}"`);
  return copy;
}

module.exports = { textFor };
