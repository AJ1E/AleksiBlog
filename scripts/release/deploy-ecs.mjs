#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_SITE_URL,
  REPO_SLUG,
  assertOriginIsAleksiBlog,
  checkVerifyCiForCommit,
  getOriginMainSha,
  getRepoRoot,
  isMainModule,
  isValidSha,
  runCommand,
  sleep,
} from "./common.mjs";
import { verifySite } from "./verify-site.mjs";

const VALID_MODES = new Set(["workflow", "ssh"]);

function printUsage() {
  console.log(`Usage: node scripts/release/deploy-ecs.mjs (--dry-run | --confirm) [options]

Options:
  --confirm                    Execute production ECS deployment
  --dry-run                    Verify commit/CI, workflow/secrets/SSH availability, and live site
  --commit <40-hex-sha>        Target commit SHA (defaults to origin/main)
  --mode <ssh|workflow>        Deployment mode (default: ssh)
  --ssh-host <alias>           SSH host alias for --mode ssh (default: ECS_SSH_HOST or 'aleksiz-ecs')`);
}

function parseCliArgs(argv) {
  const opts = {
    confirm: false,
    dryRun: false,
    commit: "",
    mode: "ssh",
    sshHost: (process.env.ECS_SSH_HOST || "aleksiz-ecs").trim(),
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--confirm") {
      opts.confirm = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--commit") {
      if (i + 1 >= argv.length) throw new Error("--commit requires a 40-char hex SHA");
      opts.commit = argv[++i].trim();
    } else if (arg.startsWith("--commit=")) {
      opts.commit = arg.slice("--commit=".length).trim();
    } else if (arg === "--mode") {
      if (i + 1 >= argv.length) throw new Error("--mode requires a value (workflow|ssh)");
      opts.mode = argv[++i].trim().toLowerCase();
    } else if (arg.startsWith("--mode=")) {
      opts.mode = arg.slice("--mode=".length).trim().toLowerCase();
    } else if (arg === "--ssh-host") {
      if (i + 1 >= argv.length) throw new Error("--ssh-host requires an alias");
      opts.sshHost = argv[++i].trim();
    } else if (arg.startsWith("--ssh-host=")) {
      opts.sshHost = arg.slice("--ssh-host=".length).trim();
    } else if (arg === "-h" || arg === "--help") {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }

  if (!opts.confirm && !opts.dryRun) {
    throw new Error("Refusing to run: pass either --dry-run or --confirm explicitly.");
  }
  if (opts.confirm && opts.dryRun) {
    throw new Error("Cannot pass both --confirm and --dry-run.");
  }
  if (!VALID_MODES.has(opts.mode)) {
    throw new Error(`Invalid --mode '${opts.mode}'. Expected: workflow or ssh.`);
  }
  if (opts.commit && !isValidSha(opts.commit)) {
    throw new Error(`--commit must be a valid 40-character hex SHA, got: ${opts.commit}`);
  }
  if (!opts.sshHost || opts.sshHost.startsWith("-") || /\s/.test(opts.sshHost)) {
    throw new Error(`Invalid --ssh-host alias: '${opts.sshHost}'`);
  }

  return opts;
}

function resolveAndValidateCommit(root, requestedCommit) {
  const originMainSha = getOriginMainSha(root, { fetch: true });
  const targetSha = (requestedCommit || originMainSha).toLowerCase();

  if (!isValidSha(targetSha)) {
    throw new Error(`Invalid target commit SHA: ${targetSha}`);
  }

  const ancestorRes = runCommand("git", [
    "-C",
    root,
    "merge-base",
    "--is-ancestor",
    targetSha,
    "origin/main",
  ]);
  if (!ancestorRes.ok) {
    throw new Error(
      `Commit ${targetSha} is NOT an ancestor of origin/main (${originMainSha}); refusing to deploy unmerged commit.`,
    );
  }

  const ci = checkVerifyCiForCommit(targetSha);
  return { originMainSha, targetSha, ci };
}

function checkGhSecretsEndpoint(endpoint) {
  const res = runCommand("gh", ["api", endpoint]);
  if (!res.ok) {
    return {
      ok: false,
      names: [],
      detail: (res.stderr || res.error?.message || `exit ${res.status}`).trim().split(/\r?\n/)[0],
    };
  }
  try {
    const data = JSON.parse(res.stdout || "{}");
    const names = Array.isArray(data.secrets)
      ? data.secrets.map((s) => s?.name).filter(Boolean)
      : [];
    return { ok: true, names, detail: `${names.length} secret(s) configured` };
  } catch (err) {
    return { ok: false, names: [], detail: `Invalid JSON: ${err.message}` };
  }
}

function checkSshAlias(alias) {
  const res = runCommand("ssh", ["-G", alias]);
  if (!res.ok) {
    return {
      ok: false,
      configured: false,
      detail: (res.stderr || res.error?.message || `ssh -G exited ${res.status}`).trim(),
    };
  }

  // Never print resolved IP/hostname from ssh -G; only inspect whether an alias overrides defaults.
  const lines = res.stdout.split(/\r?\n/);
  let resolvedHost = "";
  let identityFiles = [];
  for (const line of lines) {
    if (line.startsWith("hostname ")) {
      resolvedHost = line.slice("hostname ".length).trim();
    } else if (line.startsWith("identityfile ")) {
      identityFiles.push(line.slice("identityfile ".length).trim());
    }
  }
  const hasExplicitHost = Boolean(resolvedHost) && resolvedHost !== alias;
  return {
    ok: true,
    configured: hasExplicitHost,
    detail: hasExplicitHost
      ? `ssh -G resolved alias '${alias}' (${identityFiles.length} identity file entry/entries)`
      : `ssh -G succeeded for '${alias}' (no distinct HostName override detected in ssh config)`,
  };
}

function listDeployWorkflowRunIds() {
  const res = runCommand("gh", [
    "run",
    "list",
    "--repo",
    REPO_SLUG,
    "--workflow",
    "deploy.yml",
    "--limit",
    "10",
    "--json",
    "databaseId",
  ]);
  if (!res.ok) return new Set();
  try {
    const runs = JSON.parse(res.stdout || "[]");
    return new Set(
      (Array.isArray(runs) ? runs : []).map((r) => Number(r.databaseId)).filter(Number.isFinite),
    );
  } catch {
    return new Set();
  }
}

async function locateDispatchedRun(previousIds, dispatchEpochMs) {
  for (let attempt = 0; attempt < 20; attempt++) {
    await sleep(3000);
    const res = runCommand("gh", [
      "run",
      "list",
      "--repo",
      REPO_SLUG,
      "--workflow",
      "deploy.yml",
      "--event",
      "workflow_dispatch",
      "--branch",
      "main",
      "--limit",
      "10",
      "--json",
      "databaseId,status,conclusion,url,createdAt,headSha",
    ]);
    if (!res.ok) continue;

    let runs;
    try {
      runs = JSON.parse(res.stdout || "[]");
    } catch {
      continue;
    }

    const candidates = (Array.isArray(runs) ? runs : [])
      .filter((r) => {
        const id = Number(r.databaseId);
        if (!Number.isFinite(id) || previousIds.has(id)) return false;
        const createdMs = Date.parse(r.createdAt || "");
        return !Number.isFinite(createdMs) || createdMs >= dispatchEpochMs - 15000;
      })
      .sort((a, b) => Number(b.databaseId) - Number(a.databaseId));

    if (candidates.length > 0) {
      return candidates[0];
    }
  }
  return null;
}

function readRemoteDeployScript(root) {
  const scriptPath = path.join(root, "deploy", "ecs-remote-deploy.sh");
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Missing remote deploy script: ${scriptPath}`);
  }
  // Normalize CRLF -> LF so piping from Windows to Linux `bash -s` never fails on `\r`.
  return fs.readFileSync(scriptPath, "utf8").replace(/\r\n/g, "\n");
}

function runRemoteDeployScript(scriptText, sshHost, remoteArgs) {
  const safeArgs = remoteArgs.map((arg) => {
    if (!/^(?:--rollback|[0-9a-f]{40})$/.test(arg)) {
      throw new Error(`Unsafe remote deploy argument: ${arg}`);
    }
    return arg;
  });
  const remoteCmd = `if [ "$(id -u)" -eq 0 ]; then exec bash -s -- ${safeArgs.join(" ")}; else exec sudo -n bash -s -- ${safeArgs.join(" ")}; fi`;
  return runCommand(
    "ssh",
    [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      sshHost,
      remoteCmd,
    ],
    {
      input: scriptText,
      stdio: ["pipe", "inherit", "inherit"],
    },
  );
}

async function runDryRun(root, opts) {
  console.log("=== deploy-ecs DRY RUN ===");
  console.log(`Target repo    : ${REPO_SLUG}`);
  console.log(`Mode           : ${opts.mode}`);
  console.log(`SSH alias      : ${opts.sshHost}`);
  console.log("");

  let targetSha = "";
  let originMainSha = "";
  let ciPassed = false;
  try {
    const resolved = resolveAndValidateCommit(root, opts.commit);
    originMainSha = resolved.originMainSha;
    targetSha = resolved.targetSha;
    ciPassed = resolved.ci.passed;
    console.log(`[PASS] origin/main -> ${originMainSha}`);
    console.log(`[PASS] target commit -> ${targetSha} (ancestor of origin/main)`);
    console.log(
      `[${resolved.ci.passed ? "PASS" : "FAIL"}] Verify CI -> ${resolved.ci.message}`,
    );
  } catch (err) {
    console.log(`[FAIL] target commit / CI check -> ${err.message}`);
  }

  const deployWorkflowPath = path.join(root, ".github", "workflows", "deploy.yml");
  const workflowExists = fs.existsSync(deployWorkflowPath);
  console.log(
    `[${workflowExists ? "PASS" : opts.mode === "workflow" ? "FAIL" : "WARN"}] .github/workflows/deploy.yml -> ${
      workflowExists ? "present" : "missing"
    }`,
  );

  const remoteScriptPath = path.join(root, "deploy", "ecs-remote-deploy.sh");
  const remoteScriptExists = fs.existsSync(remoteScriptPath);
  console.log(
    `[${remoteScriptExists ? "PASS" : opts.mode === "ssh" ? "FAIL" : "INFO"}] deploy/ecs-remote-deploy.sh -> ${
      remoteScriptExists ? "present" : "missing"
    }`,
  );

  const repoSecrets = checkGhSecretsEndpoint(`repos/${REPO_SLUG}/actions/secrets`);
  console.log(
    `[${opts.mode === "workflow" ? (repoSecrets.ok ? "PASS" : "WARN") : "INFO"}] GitHub repo secrets -> ${repoSecrets.detail}${
      repoSecrets.names.length ? ` (${repoSecrets.names.join(", ")})` : ""
    }`,
  );

  const envSecrets = checkGhSecretsEndpoint(
    `repos/${REPO_SLUG}/environments/production/secrets`,
  );
  console.log(
    `[${opts.mode === "workflow" ? (envSecrets.ok ? "PASS" : "WARN") : "INFO"}] GitHub 'production' env secrets -> ${envSecrets.detail}${
      envSecrets.names.length ? ` (${envSecrets.names.join(", ")})` : ""
    }`,
  );

  const sshCheck = checkSshAlias(opts.sshHost);
  const sshReady = sshCheck.ok && sshCheck.configured;
  console.log(
    `[${sshReady ? "PASS" : opts.mode === "ssh" ? "FAIL" : "WARN"}] SSH config (${opts.sshHost}) -> ${sshCheck.detail}`,
  );

  let sshProbeOk = true;
  if (opts.mode === "ssh" && sshReady) {
    const probeRes = runCommand("ssh", [
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "ConnectTimeout=10",
      opts.sshHost,
      "id -u >/dev/null && test -x /usr/local/sbin/aleksiz-release && test -d /var/www/aleksiz/repo/.git && nginx -t >/dev/null 2>&1 && systemctl is-active --quiet nginx aleksiz-astro.service",
    ]);
    sshProbeOk = probeRes.ok;
    console.log(
      `[${sshProbeOk ? "PASS" : "FAIL"}] SSH live deploy readiness (${opts.sshHost}) -> ${
        sshProbeOk
          ? "non-interactive auth, release script, repo, nginx, and astro service verified"
          : (probeRes.stderr || probeRes.error?.message || `exit ${probeRes.status}`).trim().split(/\r?\n/)[0]
      }`,
    );
  }

  console.log(`\n[RUN ] Verifying live site (${DEFAULT_SITE_URL})...`);
  const siteCheck = await verifySite({ baseUrl: DEFAULT_SITE_URL });

  const modeReady =
    opts.mode === "workflow"
      ? workflowExists
      : remoteScriptExists && sshReady && sshProbeOk;

  const ok = Boolean(targetSha) && ciPassed && modeReady && siteCheck.ok;
  console.log(`\n=== deploy-ecs DRY RUN ${ok ? "PASSED" : "FAILED"} ===`);
  process.exit(ok ? 0 : 1);
}

async function runConfirmWorkflow(root, opts, targetSha) {
  const workflowPath = path.join(root, ".github", "workflows", "deploy.yml");
  if (!fs.existsSync(workflowPath)) {
    throw new Error(`Missing workflow file: ${workflowPath}`);
  }

  const previousIds = listDeployWorkflowRunIds();
  const dispatchEpochMs = Date.now();

  console.log(`[RUN ] Dispatching deploy.yml for ${targetSha} on ${REPO_SLUG}...`);
  runCommand(
    "gh",
    [
      "workflow",
      "run",
      "deploy.yml",
      "--repo",
      REPO_SLUG,
      "--ref",
      "main",
      "-f",
      `commit_sha=${targetSha}`,
    ],
    { throwOnError: true, stdio: "inherit" },
  );

  console.log("[WAIT] Locating newly dispatched workflow run...");
  const newRun = await locateDispatchedRun(previousIds, dispatchEpochMs);
  if (!newRun) {
    throw new Error("Dispatched deploy.yml, but could not locate the new workflow run within timeout.");
  }

  console.log(`[INFO] Watching workflow run #${newRun.databaseId}: ${newRun.url}`);
  const watchRes = runCommand(
    "gh",
    ["run", "watch", String(newRun.databaseId), "--repo", REPO_SLUG, "--exit-status"],
    { stdio: "inherit" },
  );
  if (!watchRes.ok) {
    throw new Error(`Deployment workflow run #${newRun.databaseId} failed (${newRun.url}).`);
  }

  console.log(`[RUN ] Verifying live site (${DEFAULT_SITE_URL})...`);
  const siteCheck = await verifySite({ baseUrl: DEFAULT_SITE_URL });
  if (!siteCheck.ok) {
    throw new Error(`Post-deploy verification failed for ${DEFAULT_SITE_URL} (workflow run: ${newRun.url}).`);
  }

  console.log("\n=== Deployment Summary (workflow) ===");
  console.log(`Target Commit : ${targetSha}`);
  console.log(`Workflow Run  : ${newRun.url}`);
  console.log(`Site Verify   : PASS (${DEFAULT_SITE_URL})`);
}

async function runConfirmSsh(root, opts, targetSha) {
  const scriptText = readRemoteDeployScript(root);
  const sshCheck = checkSshAlias(opts.sshHost);
  if (!sshCheck.ok || !sshCheck.configured) {
    throw new Error(`SSH alias check failed for '${opts.sshHost}': ${sshCheck.detail}`);
  }

  console.log(`[RUN ] Deploying ${targetSha} via SSH host alias '${opts.sshHost}'...`);
  const deployRes = runRemoteDeployScript(scriptText, opts.sshHost, [targetSha]);
  if (!deployRes.ok) {
    throw new Error(`Remote SSH deploy failed with exit code ${deployRes.status}.`);
  }

  console.log(`[RUN ] Verifying live site (${DEFAULT_SITE_URL})...`);
  const siteCheck = await verifySite({ baseUrl: DEFAULT_SITE_URL });
  if (!siteCheck.ok) {
    console.error(`[FAIL] Post-deploy verification failed; triggering remote rollback on '${opts.sshHost}'...`);
    const rollbackRes = runRemoteDeployScript(scriptText, opts.sshHost, ["--rollback"]);
    if (!rollbackRes.ok) {
      throw new Error(
        `Post-deploy verification failed AND remote rollback failed (exit ${rollbackRes.status}). Immediate manual check required!`,
      );
    }
    throw new Error("Post-deploy verification failed; remote rollback executed.");
  }

  console.log("\n=== Deployment Summary (ssh) ===");
  console.log(`Target Commit : ${targetSha}`);
  console.log(`SSH Alias     : ${opts.sshHost}`);
  console.log(`Site Verify   : PASS (${DEFAULT_SITE_URL})`);
}

async function runConfirm(root, opts) {
  const { targetSha, ci } = resolveAndValidateCommit(root, opts.commit);
  if (!ci.passed) {
    throw new Error(`Cannot deploy ${targetSha}: ${ci.message}`);
  }
  console.log(`[PASS] Target commit ${targetSha} verified on origin/main and Verify CI passed.`);

  if (opts.mode === "workflow") {
    await runConfirmWorkflow(root, opts, targetSha);
  } else {
    await runConfirmSsh(root, opts, targetSha);
  }
}

if (isMainModule(import.meta.url)) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const root = getRepoRoot();
    assertOriginIsAleksiBlog(root);

    if (opts.dryRun) {
      await runDryRun(root, opts);
    } else {
      await runConfirm(root, opts);
    }
  } catch (err) {
    console.error(`deploy-ecs error: ${err.message}`);
    process.exit(1);
  }
}
