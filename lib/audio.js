/*
 * Purpose: classify media sources and build argv-only audio extraction commands.
 * Usage: pass captures to ffmpegArgs/ytdlpArgs; never join the returned argv in a shell.
 * Consumes: capture timing/source data, configured padding, paths, and page URLs.
 * Produces: source kinds, deterministic clip names, and tool argument arrays.
 * Callers: plugin/main.js and Node acceptance tests.
 */

"use strict";

function paddedSpan(capture, padSeconds) {
  if (typeof padSeconds !== "number" || !Number.isFinite(padSeconds) || padSeconds < 0) {
    throw new TypeError("padSeconds must be a non-negative finite number");
  }
  const start = Math.max(0, capture.start - padSeconds);
  const end = capture.end + padSeconds;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new RangeError("capture must have a positive finite time span");
  }
  return [String(start), String(end)];
}

function ffmpegArgs(capture, outPath, padSeconds) {
  const [start, end] = paddedSpan(capture, padSeconds);
  return [
    "-hide_banner", "-loglevel", "error", "-ss", start, "-to", end,
    "-i", capture.source, "-vn", "-ac", "1", "-c:a", "libmp3lame",
    "-q:a", "4", "-y", outPath,
  ];
}

function ytdlpArgs(pageUrl, capture, outPath, padSeconds, ffmpegPath) {
  const [start, end] = paddedSpan(capture, padSeconds);
  const outputTemplate = outPath.replace(/\.mp3$/i, "") + ".%(ext)s";
  return [
    "-q", "--no-playlist", "-f", "bestaudio", "--download-sections",
    `*${start}-${end}`, "--force-keyframes-at-cuts", "-x", "--audio-format",
    "mp3", "--ffmpeg-location", ffmpegPath, "-o", outputTemplate, pageUrl,
  ];
}

function isHttp(value) {
  return /^https?:\/\//i.test(value);
}

function sourceKind(path, streamOpenFilename) {
  const source = String(path || "");
  const stream = String(streamOpenFilename || "");
  if (isHttp(source)) return source === stream ? "http" : "ytdl";
  if (source && !/^(?:edl|dvd|bd|bluray|pipe|fd):\/\//i.test(source)) return "local";
  return "unsupported";
}

function rotateLeft(value, count) {
  return ((value << count) | (value >>> (32 - count))) >>> 0;
}

// Small dependency-free SHA-1 because IINA's JavaScriptCore does not expose node:crypto.
function sha1(text) {
  const bytes = unescape(encodeURIComponent(text)).split("").map((char) => char.charCodeAt(0));
  const bitLength = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  for (let shift = 24; shift >= 0; shift -= 8) bytes.push((high >>> shift) & 0xff);
  for (let shift = 24; shift >= 0; shift -= 8) bytes.push((low >>> shift) & 0xff);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  for (let offset = 0; offset < bytes.length; offset += 64) {
    const words = new Array(80).fill(0);
    for (let i = 0; i < 16; i += 1) {
      const base = offset + i * 4;
      words[i] = ((bytes[base] << 24) | (bytes[base + 1] << 16) |
        (bytes[base + 2] << 8) | bytes[base + 3]) >>> 0;
    }
    for (let i = 16; i < 80; i += 1) {
      words[i] = rotateLeft(words[i - 3] ^ words[i - 8] ^ words[i - 14] ^ words[i - 16], 1);
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i += 1) {
      let f;
      let k;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const temp = (rotateLeft(a, 5) + f + e + k + words[i]) >>> 0;
      e = d; d = c; c = rotateLeft(b, 30); b = a; a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].map((word) => word.toString(16).padStart(8, "0")).join("");
}

function clipName(capture) {
  return `phrase-miner-${sha1(`${capture.source}${capture.start}${capture.end}`).slice(0, 12)}.mp3`;
}

module.exports = { ffmpegArgs, ytdlpArgs, sourceKind, clipName };
