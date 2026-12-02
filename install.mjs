// Hourglass Token Club installer: the same on Mac, Linux and Windows.
//
// The copy command on the Token Rich List page downloads this file and runs it with Node.js.
// What it does, in order:
//   1. Checks you have Node.js 20 or newer.
//   2. Downloads release.json, its signature release.sig and two small scripts from
//      thehourglass.ai into a temporary folder. Read them first if you like:
//        https://thehourglass.ai/billion-token-club/connect.mjs  reads token counts from
//          your Claude Code and Codex history (counts only: never prompts, paths or files).
//          It also searches your home folder, by folder names only, for other Claude or
//          Codex history folders and counts any it finds; run connect.mjs --review to
//          turn one off. Where old history was deleted, it also reads Claude Code's own
//          daily token summary and Codex's thread list. Only totals are uploaded.
//        https://thehourglass.ai/billion-token-club/sync.mjs     sends those counts every
//          15 minutes and handles sign-in and removal
//   3. Checks release.json carries Hourglass AI's signature, and each script against the
//      fingerprint published in release.json, so a broken or altered download never runs.
//   4. Copies them into a folder of their own and starts sync.mjs, which asks you to
//      approve this machine with the same Google or GitHub account you joined with.
//      The folder: on a Mac ~/Library/Application Support/Hourglass Token Club, on Linux
//      ~/.local/state/hourglass-token-club, on Windows %LOCALAPPDATA%\Hourglass Token Club.
//
// It never asks for a password, never needs administrator rights and installs nothing else.
// To remove Token Club, run the same command with --uninstall on the end.
import { createHash, createPublicKey, verify } from "node:crypto";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// The key every release.json is signed with: the same one sync.mjs pins for its updates.
export const RELEASE_PUBLIC_KEY = "MCowBQYDK2VwAyEAi0VwqTrl++gyWx7Q3DoieudIpPlQR0b0yuQ3dal+OZk=";
const SITE = "https://thehourglass.ai/billion-token-club";
const windows = platform() === "win32";

// For testing only: a test server on this computer (127.0.0.1, ::1 or localhost, nothing
// else) and the key it signs with. The command on the page never sets these.
export function source(env = process.env) {
  const test = env.TOKEN_CLUB_TEST_SITE;
  if (!test) return { site: SITE, key: RELEASE_PUBLIC_KEY };
  const url = new URL(test);
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) throw new Error("TOKEN_CLUB_TEST_SITE must be a loopback address.");
  return { site: test.replace(/\/$/, ""), key: env.TOKEN_CLUB_TEST_KEY || RELEASE_PUBLIC_KEY };
}

// The folder Token Club keeps its files in (the same rule as stateDirectory in sync.mjs).
export function folderFor(os = platform(), env = process.env, home = homedir()) {
  if (os === "darwin") return join(home, "Library/Application Support/Hourglass Token Club");
  if (os === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "Hourglass Token Club");
  if (os === "linux") return join(env.XDG_STATE_HOME || join(home, ".local/state"), "hourglass-token-club");
  return null;
}

const fail = (message) => {
  console.error(message);
  return 1;
};
const isLink = (path) => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};
const node = (args) => spawnSync(process.execPath, args, { stdio: "inherit" }).status ?? 1;

export async function main(args = process.argv.slice(2)) {
  // 1. Node.js 20 or newer.
  if (+process.versions.node.split(".")[0] < 20) return fail("Token Club needs Node.js 20 or newer. Install it from https://nodejs.org, then run this command again.");
  const folder = folderFor();
  if (!folder) return fail("Token Club works on macOS, Linux and Windows only.");

  // Removing Token Club: sync.mjs stops the background sync and deletes its own files.
  if (args[0] === "--uninstall" && args.length === 1) {
    if (isLink(folder) || !lstatSync(join(folder, "sync.mjs"), { throwIfNoEntry: false })?.isFile()) return fail("Token Club is not installed here.");
    return node([join(folder, "sync.mjs"), "--uninstall"]);
  }
  if (args.length) return fail("Usage: install.mjs [--uninstall]");

  // 2. Download into a temporary folder that is deleted when this script ends.
  let site, key;
  try {
    ({ site, key } = source());
  } catch (error) {
    return fail(error.message);
  }
  const download = mkdtempSync(join(tmpdir(), "hourglass-token-club-"));
  try {
    for (const file of ["release.json", "release.sig", "connect.mjs", "sync.mjs"]) {
      const response = await fetch(site + "/" + file, { redirect: "error", signal: AbortSignal.timeout(30000) });
      if (!response.ok) return fail(`Token Club: ${file} could not be downloaded. Nothing was installed. Run the command again.`);
      writeFileSync(join(download, file), Buffer.from(await response.arrayBuffer()), { mode: 0o600 });
    }

    // 3a. release.json must carry a valid signature: one line of release.sig must verify
    // over its exact bytes with the pinned key (a key rotation signs with two keys).
    const manifest = readFileSync(join(download, "release.json"));
    const publicKey = createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" });
    const lines = readFileSync(join(download, "release.sig"), "utf8").split("\n").map((line) => line.trim()).filter(Boolean);
    if (!lines.some((line) => verify(null, manifest, publicKey, Buffer.from(line, "base64"))))
      return fail("Token Club: release.json did not match its published signature. Nothing was installed. Run the command again.");

    // 3b. Each file's SHA-256 fingerprint must match release.json before anything runs.
    const expected = JSON.parse(manifest.toString("utf8")).sha256 ?? {};
    for (const file of ["connect.mjs", "sync.mjs"]) {
      const actual = createHash("sha256").update(readFileSync(join(download, file))).digest("hex");
      if (!expected[file] || expected[file] !== actual) return fail(`Token Club: ${file} did not match its published fingerprint. Nothing was installed. Run the command again.`);
    }

    // 4. Copy into the Token Club folder (never through a link) and start it.
    if (isLink(folder)) return fail("Token Club: the install folder is a link. Nothing was installed.");
    mkdirSync(folder, { recursive: true });
    // File modes mean nothing on Windows, where the user profile's own access rules apply.
    if (!windows) chmodSync(folder, 0o700);
    for (const file of ["connect.mjs", "sync.mjs"]) {
      rmSync(join(folder, file), { force: true });
      copyFileSync(join(download, file), join(folder, file));
      if (!windows) chmodSync(join(folder, file), 0o600);
    }
  } finally {
    rmSync(download, { recursive: true, force: true });
  }
  return node([join(folder, "sync.mjs"), "--install"]);
}

// Run directly (node install.mjs), or through the copy command, which imports this file and calls main.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then((code) => (process.exitCode = code));
