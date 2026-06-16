#!/usr/bin/env node
/**
 * Print the git-derived version string to stdout, matching the logic in
 * paper_vault/_version.py so that release artifacts use the same version
 * shown in the About dialog.
 *
 * Usage: node scripts/sync-version.js   → prints "0.1.3" or "0.0.116-dev"
 *
 * Used by the build:electron script to pass the version to electron-builder
 * via --config.extraMetadata.version, avoiding any modification of package.json.
 */

const { execSync } = require("child_process");
const path = require("path");

const PROJECT_ROOT = path.resolve(__dirname, "..");

function runGit(...args) {
  try {
    const out = execSync(["git", "--no-pager", ...args].join(" "), {
      cwd: PROJECT_ROOT,
      encoding: "utf-8",
      timeout: 5000,
    });
    return (typeof out === "string" ? out : out.toString()).trim();
  } catch {
    return null;
  }
}

function isDirty() {
  const out = runGit("status", "--porcelain");
  return Boolean(out && out.trim());
}

function latestSemverTag() {
  const out = runGit("tag", "--sort=-creatordate", "--merged", "HEAD");
  if (!out) return null;
  for (const tag of out.split("\n")) {
    if (/^v?\d+\.\d+\.\d+$/.test(tag)) return tag;
  }
  return null;
}

function commitsSince(tag) {
  const out = runGit("rev-list", "--count", `${tag}..HEAD`);
  return out ? parseInt(out, 10) : 0;
}

function totalCommits() {
  const out = runGit("rev-list", "--count", "HEAD");
  return out ? parseInt(out, 10) : 0;
}

function computeVersion() {
  const tag = latestSemverTag();
  let version;
  if (tag) {
    const m = commitsSince(tag);
    const match = tag.match(/^v?(\d+)\.(\d+)\.\d+$/);
    if (!match) return "0.0.0";
    version = `${match[1]}.${match[2]}.${m}`;
  } else {
    const n = totalCommits();
    version = `0.0.${n}`;
  }
  if (isDirty()) version += "-dev";
  return version;
}

process.stdout.write(computeVersion());
