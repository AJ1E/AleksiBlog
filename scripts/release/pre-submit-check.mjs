#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import {
  assertOriginIsAleksiBlog,
  getRepoRoot,
  isMainModule,
  runCommand,
  scanRepoHygiene,
} from "./common.mjs";

function parseCliArgs(argv) {
  let skipAudit = false;
  let json = false;

  for (const arg of argv) {
    if (arg === "--skip-audit") {
      skipAudit = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "-h" || arg === "--help") {
      console.log("Usage: node scripts/release/pre-submit-check.mjs [--skip-audit] [--json]");
      process.exit(0);
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }

  return { skipAudit, json };
}

function readPackageScripts(root) {
  const pkgPath = path.join(root, "package.json");
  if (!fs.existsSync(pkgPath)) return {};
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  return pkg && typeof pkg.scripts === "object" && pkg.scripts ? pkg.scripts : {};
}

function summarizeCommandFailure(res) {
  const combined = `${res.stderr || ""}\n${res.stdout || ""}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const tail = combined.slice(-8).join(" | ");
  return tail || `Exited with status ${res.status}`;
}

export function runPreSubmitChecks(options = {}) {
  const root = options.root || getRepoRoot();
  const skipAudit = Boolean(options.skipAudit);
  const quiet = Boolean(options.json || options.silent);
  const steps = [];

  const log = (msg) => {
    if (!quiet) console.log(msg);
  };

  // 1. Origin remote verification
  try {
    const origin = assertOriginIsAleksiBlog(root);
    steps.push({ name: "origin", status: "pass", detail: origin.originUrl });
    log(`[PASS] origin -> ${origin.originUrl}`);
  } catch (err) {
    steps.push({ name: "origin", status: "fail", detail: err.message });
    log(`[FAIL] origin -> ${err.message}`);
  }

  // 2. Repository hygiene & secret pattern scan
  try {
    const hygiene = scanRepoHygiene(root);
    if (hygiene.ok) {
      steps.push({ name: "hygiene", status: "pass", issues: [] });
      log("[PASS] hygiene -> no forbidden files, diff markers, or secret patterns");
    } else {
      steps.push({ name: "hygiene", status: "fail", issues: hygiene.issues });
      log(`[FAIL] hygiene -> ${hygiene.issues.length} issue(s) found:`);
      for (const issue of hygiene.issues) {
        log(`       - ${issue.file} [${issue.rule}]`);
      }
    }
  } catch (err) {
    steps.push({ name: "hygiene", status: "fail", detail: err.message, issues: [] });
    log(`[FAIL] hygiene -> ${err.message}`);
  }

  const telemetryEnv = { ASTRO_TELEMETRY_DISABLED: "1" };

  // 3. pnpm build
  log("[RUN ] pnpm build (ASTRO_TELEMETRY_DISABLED=1)...");
  const buildRes = runCommand("pnpm", ["build"], {
    cwd: root,
    env: telemetryEnv,
    stdio: quiet ? "pipe" : "inherit",
  });
  if (buildRes.ok) {
    steps.push({ name: "build", status: "pass" });
    log("[PASS] pnpm build");
  } else {
    const detail = quiet ? summarizeCommandFailure(buildRes) : `Exited with status ${buildRes.status}`;
    steps.push({ name: "build", status: "fail", detail });
    log(`[FAIL] pnpm build -> ${detail}`);
  }

  // 4. pnpm check (if defined in package.json)
  const scripts = readPackageScripts(root);
  if (typeof scripts.check === "string" && scripts.check.trim()) {
    log("[RUN ] pnpm check...");
    const checkRes = runCommand("pnpm", ["check"], {
      cwd: root,
      env: telemetryEnv,
      stdio: quiet ? "pipe" : "inherit",
    });
    if (checkRes.ok) {
      steps.push({ name: "check", status: "pass" });
      log("[PASS] pnpm check");
    } else {
      const detail = quiet ? summarizeCommandFailure(checkRes) : `Exited with status ${checkRes.status}`;
      steps.push({ name: "check", status: "fail", detail });
      log(`[FAIL] pnpm check -> ${detail}`);
    }
  } else {
    steps.push({ name: "check", status: "skip", detail: "No scripts.check in package.json" });
    log("[SKIP] pnpm check (no scripts.check in package.json)");
  }

  // 5. pnpm audit --prod --audit-level=high
  if (skipAudit) {
    steps.push({ name: "audit", status: "skip", detail: "Skipped via --skip-audit" });
    log("[SKIP] pnpm audit --prod --audit-level=high (--skip-audit)");
  } else {
    log("[RUN ] pnpm audit --prod --audit-level=high...");
    const auditRes = runCommand("pnpm", ["audit", "--prod", "--audit-level=high"], {
      cwd: root,
      stdio: quiet ? "pipe" : "inherit",
    });
    if (auditRes.ok) {
      steps.push({ name: "audit", status: "pass" });
      log("[PASS] pnpm audit --prod --audit-level=high");
    } else {
      const detail = quiet ? summarizeCommandFailure(auditRes) : `Exited with status ${auditRes.status}`;
      steps.push({ name: "audit", status: "fail", detail });
      log(`[FAIL] pnpm audit --prod --audit-level=high -> ${detail}`);
    }
  }

  const ok = steps.every((s) => s.status === "pass" || s.status === "skip");
  return { ok, root, steps };
}

if (isMainModule(import.meta.url)) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    const result = runPreSubmitChecks({ skipAudit: args.skipAudit, json: args.json });
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    }
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    console.error(`pre-submit-check error: ${err.message}`);
    process.exit(1);
  }
}
