/*
 * Purpose: build the locked-down Claude CLI argv and parse its streamed card proposals.
 * Usage: call claudeArgs for each chat turn and feed JSONL lines to parseStreamLine.
 * Consumes: validated Claude config, stream-json output, and a captured subtitle line.
 * Produces: CLI argv, normalized stream events, and invariant-safe proposal fields.
 * Callers: plugin/main.js and the Unit 4 Node acceptance suite.
 */

"use strict";

const englishText = require("../text/en.js");

function claudeArgs(config, message, systemPrompt, sessionId) {
  const args = [
    "-p", message,
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--model", config.claudeModel,
    "--tools", "",
    "--strict-mcp-config",
    "--setting-sources", "",
    "--append-system-prompt", systemPrompt,
  ];
  if (sessionId) args.push("--resume", sessionId);
  return args;
}

function parseStreamLine(line) {
  let value;
  try {
    value = JSON.parse(line);
  } catch (error) {
    return { kind: "other", raw: line };
  }
  if (value.type === "system" && value.subtype === "init" && value.session_id) {
    return { kind: "init", sessionId: value.session_id };
  }
  const delta = value.type === "stream_event" && value.event && value.event.type === "content_block_delta"
    ? value.event.delta : null;
  if (delta && delta.type === "text_delta" && typeof delta.text === "string") {
    return { kind: "delta", text: delta.text };
  }
  if (value.type === "result") {
    return {
      kind: "result",
      sessionId: value.session_id || null,
      isError: Boolean(value.is_error || value.subtype !== "success"),
      text: typeof value.result === "string" ? value.result : "",
    };
  }
  return { kind: "other" };
}

function extractProposal(text) {
  const pattern = /```phrase-card\s*\r?\n([\s\S]*?)```/g;
  let match;
  let last = null;
  while ((match = pattern.exec(String(text))) !== null) last = match[1];
  if (last === null) return null;
  try {
    const proposal = JSON.parse(last);
    return proposal && typeof proposal === "object" && !Array.isArray(proposal) ? proposal : null;
  } catch (error) {
    return null;
  }
}

function proposalText(proposal, key) {
  return typeof proposal[key] === "string" ? proposal[key] : "";
}

function mergeProposal(captured, proposal, copy = englishText) {
  const legacy = !Object.prototype.hasOwnProperty.call(proposal, "line") &&
    Object.prototype.hasOwnProperty.call(proposal, "korean");
  const proposedLine = proposalText(proposal, legacy ? "korean" : "line");
  const merged = {
    line: captured,
    translation: proposalText(proposal, "translation"),
    target: proposalText(proposal, "target"),
    gloss: proposalText(proposal, "gloss"),
    notes: proposalText(proposal, "notes"),
    warning: proposedLine === captured
      ? null
      : copy.changedLine,
  };
  if (legacy) {
    merged.korean = captured;
    delete merged.line;
  }
  return merged;
}

function coachPromptFor(prompts, learner, language, config) {
  const base = prompts[learner.native.id];
  if (typeof base !== "string") throw new Error(`missing coach prompt: ${learner.native.id}`);
  if (!language || !language.levelSetting) return base;
  return `${base}\n\n현재 학습 언어: ${language.name}. 현재 학습 수준: ${config[language.levelSetting]}.\n`;
}

module.exports = { claudeArgs, parseStreamLine, extractProposal, mergeProposal, coachPromptFor };
