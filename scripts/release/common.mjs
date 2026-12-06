#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_SLUG = "AJ1E/AleksiBlog";
export const DEFAULT_SITE_URL = "https://aleksiz.com";

const SHA40_RE = /^[0-9a-f]{40}$/i;
const ORIGIN_ALEKSIBLOG_RE =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)AJ1E\/AleksiBlog(?:\.git)?\/?$/i;

const FORBIDDEN_DIRS = new Set([
  ".cache",
  "local",
  "output",
  "dist",
  ".astro",
  "node_modules",
]);

const FORBIDDEN_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".db",
  ".sqlite",
  ".sqlite3",
  ".jsonl",
]);

const PLACEHOLDER_VALUES = new Set([
  "",
  "change-me",
  "changeme",
  "replace-me",
  "replace-with-at-least-16-random-characters",
  "your-password",
  "your-secret",
  "example",
  "placeholder",
  "dummy",
  "test",
  "todo",
  "redacted",
  "dev-only",
  "unset",
  "none",
  "null",
  "true",
  "false",
  "0",
  "1",
]);

// Build patterns carefully so this module itself never triggers its own secret scanner.
const PRIVATE_KEY_BEGIN_RE = new RegExp(
  "-----BEGIN " + "(?:[A-Z]+ )*" + "PRIVATE KEY-----",
);

const SECRET_RULES = [
  { rule: "github-classic-pat", regex: new RegExp("\\b" + "ghp_" + "[A-Za-z0-9]{20,}\\b") },
  { rule: "github-oauth-token", regex: new RegExp("\\b" + "gho_" + "[A-Za-z0-9]{20,}\\b") },
  { rule: "github-fine-grained-pat", regex: new RegExp("\\b" + "github_pat_" + "[A-Za-z0-9_]{20,}\\b") },
  { rule: "aws-access-key-id", regex: new RegExp("\\b" + "AKIA" + "[0-9A-Z]{16}\\b") },
  { rule: "google-api-key", regex: new RegExp("\\b" + "AIza" + "[0-9A-Za-z_-]{20,}\\b") },
  { rule: "private-key-block", regex: PRIVATE_KEY_BEGIN_RE },
];

const SITE_AUTH_ASSIGN_RE =
  /\b(SITE_AUTH_PASSWORD|SITE_AUTH_SECRET)\s*=\s*("[^"]*"|'[^']*'|[^\s#;`"'<>]+)/g;

export function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  return path.resolve(process.argv[1]) === fileURLToPath(metaUrl);
}

export function isValidSha(value) {
  return typeof value === "string" && SHA40_RE.test(value.trim());
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function sanitizeUrlCredentials(urlText) {
  return String(urlText || "").replace(/(https?:\/\/)([^@\s/]+)@/gi, "$1***@");
}

export function runCommand(cmd, args = [], opts = {}) {
  const isWin = process.platform === "win32";
  const needsShell =
    opts.shell !== undefined
      ? opts.shell
      : isWin && /^(pnpm|npm|npx)(\.(cmd|bat))?$/i.test(cmd);

  const env = opts.env ? { ...process.env, ...opts.env } : process.env;
  const stdio = opts.stdio ?? "pipe";

  const result = spawnSync(cmd, args, {
    cwd: opts.cwd ?? process.cwd(),
    env,
    input: opts.input,
    encoding: opts.encoding ?? "utf8",
    stdio,
    shell: needsShell,
    timeout: opts.timeout,
    maxBuffer: opts.maxBuffer ?? 32 * 1024 * 1024,
    windowsHide: true,
  });

  const status = result.status ?? (result.error ? 1 : 0);
  const ok = !result.error && status === 0;
  const stdout = typeof result.stdout === "string" ? result.stdout : "";
  const stderr = typeof result.stderr === "string" ? result.stderr : "";

  if (opts.throwOnError && !ok) {
    const detail = (stderr || stdout || result.error?.message || `exit ${status}`).trim();
    throw new Error(`Command failed (${cmd} ${args.join(" ")}): ${detail}`);
  }

  return {
    ok,
    status,
    stdout,
    stderr,
    error: result.error ?? null,
  };
}

export function getRepoRoot(cwd = process.cwd()) {
  const res = runCommand("git", ["rev-parse", "--show-toplevel"], { cwd });
  if (!res.ok) {
    throw new Error(`Not inside a git repository: ${(res.stderr || res.error?.message || "").trim()}`);
  }
  return path.resolve(res.stdout.trim());
}

export function assertOriginIsAleksiBlog(root) {
  const res = runCommand("git", ["-C", root, "remote", "get-url", "origin"]);
  if (!res.ok) {
    throw new Error(`Failed to read git remote 'origin': ${(res.stderr || "").trim()}`);
  }
  const originUrl = res.stdout.trim();
  if (!ORIGIN_ALEKSIBLOG_RE.test(originUrl)) {
    throw new Error(
      `Git remote 'origin' must target ${REPO_SLUG}, got: ${sanitizeUrlCredentials(originUrl)}`,
    );
  }
  return { ok: true, originUrl: sanitizeUrlCredentials(originUrl) };
}

export function getOriginMainSha(root, opts = {}) {
  if (opts.fetch) {
    const fetchRes = runCommand("git", ["-C", root, "fetch", "origin", "main"]);
    if (!fetchRes.ok) {
      throw new Error(`Failed to fetch origin/main: ${(fetchRes.stderr || "").trim()}`);
    }
  }
  const res = runCommand("git", ["-C", root, "rev-parse", "--verify", "origin/main"]);
  if (!res.ok) {
    throw new Error(`Failed to resolve origin/main: ${(res.stderr || "").trim()}`);
  }
  const sha = res.stdout.trim().toLowerCase();
  if (!isValidSha(sha)) {
    throw new Error(`Resolved origin/main is not a valid 40-char SHA: ${sha}`);
  }
  return sha;
}

export function checkVerifyCiForCommit(sha) {
  if (!isValidSha(sha)) {
    return {
      ok: false,
      state: "invalid",
      passed: false,
      pending: false,
      failed: true,
      runs: [],
      latestRun: null,
      message: `Invalid commit SHA: ${sha}`,
    };
  }

  const res = runCommand("gh", [
    "run",
    "list",
    "--repo",
    REPO_SLUG,
    "--commit",
    sha,
    "--workflow",
    "Verify",
    "--json",
    "databaseId,status,conclusion,url,headSha",
  ]);

  if (!res.ok) {
    return {
      ok: false,
      state: "error",
      passed: false,
      pending: false,
      failed: false,
      runs: [],
      latestRun: null,
      message: (res.stderr || res.error?.message || "Failed to query Verify workflow runs").trim(),
    };
  }

  let runs;
  try {
    runs = JSON.parse(res.stdout || "[]");
  } catch (err) {
    return {
      ok: false,
      state: "error",
      passed: false,
      pending: false,
      failed: false,
      runs: [],
      latestRun: null,
      message: `Invalid JSON from gh run list: ${err.message}`,
    };
  }

  const matchingRuns = (Array.isArray(runs) ? runs : [])
    .filter((r) => !r.headSha || r.headSha.toLowerCase() === sha.toLowerCase())
    .sort((a, b) => Number(b.databaseId || 0) - Number(a.databaseId || 0));

  if (matchingRuns.length === 0) {
    return {
      ok: false,
      state: "missing",
      passed: false,
      pending: false,
      failed: false,
      runs: [],
      latestRun: null,
      message: `No Verify workflow run found for commit ${sha}`,
    };
  }

  const latest = matchingRuns[0];
  if (latest.status !== "completed") {
    return {
      ok: false,
      state: "pending",
      passed: false,
      pending: true,
      failed: false,
      runs: matchingRuns,
      latestRun: latest,
      message: `Verify workflow is ${latest.status} (${latest.url || latest.databaseId})`,
    };
  }

  if (latest.conclusion === "success") {
    return {
      ok: true,
      state: "passed",
      passed: true,
      pending: false,
      failed: false,
      runs: matchingRuns,
      latestRun: latest,
      message: `Verify workflow passed (${latest.url || latest.databaseId})`,
    };
  }

  return {
    ok: false,
    state: "failed",
    passed: false,
    pending: false,
    failed: true,
    runs: matchingRuns,
    latestRun: latest,
    message: `Verify workflow concluded with '${latest.conclusion}' (${latest.url || latest.databaseId})`,
  };
}

function parsePorcelainZ(output) {
  const entries = [];
  const tokens = output.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const x = token[0];
    const y = token[1];
    const filePath = token.slice(3);
    entries.push({ x, y, file: filePath });
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      // Skip original source path in NUL-delimited rename/copy pair.
      i += 1;
    }
  }
  return entries;
}

function checkForbiddenPath(filePath) {
  const normalized = filePath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!normalized) return null;
  const parts = normalized.split("/");
  const base = parts[parts.length - 1];
  const lowerBase = base.toLowerCase();

  if (base === ".env" || (base.startsWith(".env.") && base !== ".env.example")) {
    return "forbidden-env-file";
  }
  if (base === ".password" || base === ".password.secret") {
    return "forbidden-password-file";
  }
  if (base === ".key") {
    return "forbidden-key-file";
  }
  for (const ext of FORBIDDEN_EXTENSIONS) {
    if (lowerBase.endsWith(ext)) {
      return `forbidden-extension(${ext})`;
    }
  }
  for (const part of parts) {
    if (FORBIDDEN_DIRS.has(part)) {
      return `forbidden-directory(${part}/)`;
    }
    if (part === "--json") {
      return "forbidden-path(--json)";
    }
  }
  return null;
}

function isPlaceholderValue(rawValue) {
  let val = String(rawValue || "").trim();
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    val = val.slice(1, -1).trim();
  }

  const lower = val.toLowerCase();
  if (PLACEHOLDER_VALUES.has(lower)) return true;
  if (/^<.*>$/.test(val)) return true;
  if (/^\$\{.*\}$/.test(val) || /^\$[A-Z_][A-Z0-9_]*$/i.test(val)) return true;
  if (/^\{\{.*\}\}$/.test(val)) return true;
  if (/^(replace|your|example|dummy|sample)[-_]/i.test(lower)) return true;
  if (/^\.{3,}$/.test(val) || /^[*xX]{3,}$/.test(val)) return true;
  return false;
}

function scanLineForSecrets(line) {
  const matchedRules = [];
  for (const { rule, regex } of SECRET_RULES) {
    if (regex.test(line)) {
      matchedRules.push(rule);
    }
  }

  SITE_AUTH_ASSIGN_RE.lastIndex = 0;
  let match;
  while ((match = SITE_AUTH_ASSIGN_RE.exec(line)) !== null) {
    const varName = match[1];
    const value = match[2];
    if (!isPlaceholderValue(value)) {
      matchedRules.push(`non-placeholder-${varName}`);
    }
  }

  return matchedRules;
}

function scanDiffForSecrets(diffText, findingsMap) {
  let currentFile = null;
  const lines = diffText.split(/\r?\n/);

  for (const line of lines) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim();
      continue;
    }
    if (line.startsWith("+++ /dev/null")) {
      currentFile = null;
      continue;
    }
    if (!currentFile || !line.startsWith("+") || line.startsWith("+++")) {
      continue;
    }
    const contentLine = line.slice(1);
    const rules = scanLineForSecrets(contentLine);
    for (const rule of rules) {
      const key = `${currentFile}\0${rule}`;
      if (!findingsMap.has(key)) {
        findingsMap.set(key, { file: currentFile, rule });
      }
    }
  }
}

function scanUntrackedTextFiles(root, findingsMap) {
  const res = runCommand("git", ["-C", root, "ls-files", "--others", "--exclude-standard", "-z"]);
  if (!res.ok || !res.stdout) return;

  const files = res.stdout.split("\0").filter(Boolean);
  for (const relPath of files) {
    if (checkForbiddenPath(relPath)) continue;
    const absPath = path.join(root, relPath);
    let stat;
    try {
      stat = fs.statSync(absPath);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;

    let buf;
    try {
      buf = fs.readFileSync(absPath);
    } catch {
      continue;
    }
    if (buf.includes(0)) continue; // Skip binary files safely.

    const text = buf.toString("utf8");
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const rules = scanLineForSecrets(line);
      for (const rule of rules) {
        const key = `${relPath.replace(/\\/g, "/")}\0${rule}`;
        if (!findingsMap.has(key)) {
          findingsMap.set(key, { file: relPath.replace(/\\/g, "/"), rule });
        }
      }
    }
  }
}

export function scanRepoHygiene(root) {
  const statusRes = runCommand("git", [
    "-C",
    root,
    "status",
    "--porcelain=v1",
    "--untracked-files=all",
    "-z",
  ]);
  if (!statusRes.ok) {
    throw new Error(`git status failed: ${(statusRes.stderr || "").trim()}`);
  }

  const entries = parsePorcelainZ(statusRes.stdout);
  const forbiddenPaths = [];
  for (const entry of entries) {
    const isPureDeletion =
      (entry.x === "D" && (entry.y === " " || entry.y === "D")) ||
      (entry.x === " " && entry.y === "D");
    if (isPureDeletion) continue;

    const rule = checkForbiddenPath(entry.file);
    if (rule) {
      forbiddenPaths.push({
        file: entry.file.replace(/\\/g, "/"),
        rule,
      });
    }
  }

  const diffCheckIssues = [];
  for (const args of [
    ["-C", root, "diff", "--check"],
    ["-C", root, "diff", "--cached", "--check"],
  ]) {
    const checkRes = runCommand("git", args);
    if (!checkRes.ok) {
      const lines = (checkRes.stdout + "\n" + checkRes.stderr)
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      for (const line of lines) {
        const fileMatch = line.match(/^([^:]+):(\d+):\s*(.+)$/);
        if (fileMatch) {
          diffCheckIssues.push({
            file: fileMatch[1].replace(/\\/g, "/"),
            rule: "git-diff-check",
          });
        }
      }
      if (diffCheckIssues.length === 0) {
        diffCheckIssues.push({ file: "(working-tree)", rule: "git-diff-check" });
      }
    }
  }

  const secretsMap = new Map();
  const unstagedDiff = runCommand("git", ["-C", root, "diff", "--no-color", "-U0"]);
  if (unstagedDiff.ok && unstagedDiff.stdout) {
    scanDiffForSecrets(unstagedDiff.stdout, secretsMap);
  }
  const stagedDiff = runCommand("git", ["-C", root, "diff", "--cached", "--no-color", "-U0"]);
  if (stagedDiff.ok && stagedDiff.stdout) {
    scanDiffForSecrets(stagedDiff.stdout, secretsMap);
  }
  scanUntrackedTextFiles(root, secretsMap);

  const secrets = Array.from(secretsMap.values());
  const dedupedDiffIssues = Array.from(
    new Map(diffCheckIssues.map((item) => [`${item.file}\0${item.rule}`, item])).values(),
  );

  const issues = [...forbiddenPaths, ...dedupedDiffIssues, ...secrets];

  return {
    ok: issues.length === 0,
    forbiddenPaths,
    diffCheckIssues: dedupedDiffIssues,
    secrets,
    issues,
  };
}
