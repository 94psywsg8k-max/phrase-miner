/*
 * Purpose: capture the paused video frame and prepare a bounded JPEG for Anki.
 * Usage: call makePicture once per mined line and await the returned promise before Add.
 * Consumes: IINA mpv/file APIs, the configured ffmpeg path, and the shared exec wrapper.
 * Produces: a unique JPEG name/path or a user-facing no-picture failure.
 * Callers: plugin/main.js.
 */

"use strict";

const POLL_LIMIT = 30;
const POLL_MS = 100;
const SCALE_FILTER = "scale='min(960,iw)':-2";
let sequence = 0;

function base64(bytes) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let encoded = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index];
    const second = index + 1 < bytes.length ? bytes[index + 1] : 0;
    const third = index + 2 < bytes.length ? bytes[index + 2] : 0;
    const value = (first << 16) | (second << 8) | third;
    encoded += alphabet[(value >> 18) & 63];
    encoded += alphabet[(value >> 12) & 63];
    encoded += index + 1 < bytes.length ? alphabet[(value >> 6) & 63] : "=";
    encoded += index + 2 < bytes.length ? alphabet[value & 63] : "=";
  }
  return encoded;
}

function failure(reason) {
  const detail = String(reason || "runtime error").split(/\r?\n/, 1)[0];
  return { status: "failed", error: detail };
}

function jpegArgs(framePath, outputPath) {
  return ["-hide_banner", "-loglevel", "error", "-y", "-i", framePath, "-vf", SCALE_FILTER, outputPath];
}

function readDataUrl(file, path) {
  const handle = file.handle(path, "read");
  try {
    return `data:image/jpeg;base64,${base64(handle.readToEnd())}`;
  } finally {
    handle.close();
  }
}

function waitForFrame(file, path) {
  if (file.exists(path)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let checks = 0;
    const timer = setInterval(() => {
      checks += 1;
      if (file.exists(path)) {
        clearInterval(timer);
        resolve();
      } else if (checks >= POLL_LIMIT) {
        clearInterval(timer);
        reject(new Error("screenshot file did not appear after 3 s"));
      }
    }, POLL_MS);
  });
}

// The full-size frame is several megabytes and only the shrunk JPEG is needed; a frame that
// cannot be removed must not cost the picture.
function removeFrame(file, path) {
  try {
    if (file.exists(path)) file.delete(path);
  } catch { /* left in the plugin's temp folder */ }
}

async function makePicture({ mpv, file, resolvePath, exec, ffmpegPath }) {
  sequence += 1;
  const stem = `phrase-miner-picture-${Date.now()}-${sequence}`;
  const name = `${stem}.jpg`;
  const framePath = resolvePath(`@tmp/${stem}.png`);
  const outputPath = resolvePath(`@tmp/${name}`);
  try {
    mpv.command("screenshot-to-file", [framePath, "video"]);
    await waitForFrame(file, framePath);
    const result = await exec(ffmpegPath, jpegArgs(framePath, outputPath));
    if (!result || result.status !== 0) {
      throw new Error((result && result.stderr) || "ffmpeg failed");
    }
    if (!file.exists(outputPath)) throw new Error("ffmpeg produced no JPEG");
    return { status: "ok", name, path: outputPath, src: readDataUrl(file, outputPath) };
  } catch (error) {
    return failure(error && error.message ? error.message : error);
  } finally {
    removeFrame(file, framePath);
  }
}

module.exports = { makePicture, base64, jpegArgs, POLL_LIMIT, POLL_MS, SCALE_FILTER };
