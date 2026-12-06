#!/usr/bin/env node

import {
  REPO_SLUG,
  assertOriginIsAleksiBlog,
  getOriginMainSha,
  getRepoRoot,
  isMainModule,
  runCommand,
  scanRepoHygiene,
  sleep,
} from "./common.mjs";
import { runPreSubmitChecks } from "./pre-submit-check.mjs";

const VALID_MERGE_METHODS = new Set(["merge", "squash", "rebase"]);

function printUsage() {
  console.log(`Usage: node scripts/release/submit-github.mjs (--dry-run | --confirm) [options]

Options:
  --confirm                    Execute branch/commit/push/PR/CI-watch/merge workflow
  --dry-run                    Run checks and print planned steps without mutating git/GitHub
  --branch <name>              Target working branch (cannot be 'main')
  --message <msg>              Commit message (Conventional Commit generated if omitted)
  --title <title>              PR title (defaults to commit subject)
  --draft                      Create PR as draft (skips merge)
  --no-merge                   Create/update PR and watch CI checks without merging
  --merge-method <method>      merge | squash | rebase (default: merge)
  --skip-audit                 Allowed ONLY with --dry-run`);
}

function parseCliArgs(argv) {
  const opts = {
    confirm: false,
    dryRun: false,
    branch: "",
    message: "",
    title: "",
    draft: false,
    noMerge: false,
    mergeMethod: "merge",
    skipAudit: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--confirm") {
      opts.confirm = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--draft") {
      opts.draft = true;
    } else if (arg === "--no-merge") {
      opts.noMerge = true;
    } else if (arg === "--branch") {
      if (i + 1 >= argv.length) throw new Error("--branch requires a value");
      opts.branch = argv[++i].trim();
    } else if (arg.startsWith("--branch=")) {
      opts.branch = arg.slice("--branch=".length).trim();
    } else if (arg === "--message") {
      if (i + 1 >= argv.length) throw new Error("--message requires a value");
      opts.message = argv[++i].trim();
    } else if (arg.startsWith("--message=")) {
      opts.message = arg.slice("--message=".length).trim();
    } else if (arg === "--title") {
      if (i + 1 >= argv.length) throw new Error("--title requires a value");
      opts.title = argv[++i].trim();
    } else if (arg.startsWith("--title=")) {
      opts.title = arg.slice("--title=".length).trim();
    } else if (arg === "--merge-method") {
      if (i + 1 >= argv.length) throw new Error("--merge-method requires a value");
      opts.mergeMethod = argv[++i].trim().toLowerCase();
    } else if (arg.startsWith("--merge-method=")) {
      opts.mergeMethod = arg.slice("--merge-method=".length).trim().toLowerCase();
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
  if (opts.confirm && opts.skipAudit) {
    throw new Error("--skip-audit is ONLY allowed with --dry-run, never with --confirm.");
  }
  if (!VALID_MERGE_METHODS.has(opts.mergeMethod)) {
    throw new Error(`Invalid --merge-method '${opts.mergeMethod}'. Expected: merge, squash, rebase.`);
  }
  if (opts.branch === "main" || opts.branch === "master") {
    throw new Error(`Refusing target branch '${opts.branch}': never push directly to main.`);
  }

  return opts;
}

function formatTimestampBranch() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = [
    now.getUTCFullYear(),
    pad(now.getUTCMonth() + 1),
    pad(now.getUTCDate()),
    "-",
    pad(now.getUTCHours()),
    pad(now.getUTCMinutes()),
    pad(now.getUTCSeconds()),
  ].join("");
  return `chore/release-${stamp}`;
}

function getCurrentBranch(root) {
  const res = runCommand("git", ["-C", root, "branch", "--show-current"]);
  if (!res.ok) {
    throw new Error(`Failed to detect current git branch: ${(res.stderr || "").trim()}`);
  }
  return res.stdout.trim();
}

function localBranchExists(root, branch) {
  const res = runCommand("git", ["-C", root, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  return res.ok;
}

function generateConventionalCommit(changedFiles) {
  const files = changedFiles.map((f) => f.replace(/\\/g, "/")).filter(Boolean);
  if (files.length === 0) return "chore: update repository";

  const allIn = (prefix) => files.every((f) => f.startsWith(prefix));
  const anyIn = (prefix) => files.some((f) => f.startsWith(prefix));

  if (allIn("scripts/release/")) {
    return "chore(release): update release automation scripts";
  }
  if (allIn(".github/")) {
    return "ci: update GitHub Actions workflows";
  }
  if (allIn("deploy/")) {
    return "chore(deploy): update deployment configuration";
  }
  if (allIn("docs/") || files.every((f) => f.endsWith(".md"))) {
    return "docs: update documentation";
  }
  if (allIn("src/content/blog/")) {
    return "content(blog): update blog posts";
  }
  if (allIn("src/content/projects/")) {
    return "content(projects): update project entries";
  }
  if (allIn("src/content/")) {
    return "content: update site content";
  }
  if (allIn("scripts/")) {
    return "chore(scripts): update helper scripts";
  }

  const areas = [];
  if (anyIn("src/content/")) areas.push("content");
  if (anyIn("src/")) areas.push("site");
  if (anyIn("scripts/")) areas.push("scripts");
  if (anyIn("deploy/")) areas.push("deploy");
  if (anyIn(".github/")) areas.push("ci");
  if (anyIn("docs/")) areas.push("docs");

  const summary = areas.length > 0 ? areas.join(", ") : `${files.length} file(s)`;
  return `chore: update ${summary}`;
}

function buildPrBody(root, targetBranch) {
  const logRes = runCommand("git", [
    "-C",
    root,
    "log",
    "--no-merges",
    "--pretty=format:- %h %s",
    "origin/main..HEAD",
  ]);
  const statRes = runCommand("git", ["-C", root, "diff", "--stat", "origin/main..HEAD"]);

  const commits = logRes.ok && logRes.stdout.trim() ? logRes.stdout.trim() : "- (current branch commit)";
  const diffStat = statRes.ok && statRes.stdout.trim() ? statRes.stdout.trim() : "(no diff stat)";

  return [
    `Automated submission from \`${targetBranch}\` via \`scripts/release/submit-github.mjs\`.`,
    "",
    "### Commits",
    commits,
    "",
    "### Changed Files",
    "```",
    diffStat,
    "```",
    "",
    "### Safety Gates",
    "- Origin verified against `AJ1E/AleksiBlog`",
    "- Repository hygiene & secret scan passed",
    "- `pnpm build` and `pnpm audit --prod --audit-level=high` passed",
  ].join("\n");
}

function checkGhEnvironment() {
  const authRes = runCommand("gh", ["auth", "status"]);
  const repoRes = runCommand("gh", [
    "repo",
    "view",
    REPO_SLUG,
    "--json",
    "nameWithOwner,defaultBranchRef,url",
  ]);
  let repoInfo = null;
  if (repoRes.ok) {
    try {
      repoInfo = JSON.parse(repoRes.stdout);
    } catch {
      repoInfo = null;
    }
  }
  return {
    authOk: authRes.ok,
    authDetail: (authRes.stderr || authRes.stdout || authRes.error?.message || "").trim(),
    repoOk: repoRes.ok && repoInfo?.nameWithOwner === REPO_SLUG,
    repoInfo,
    repoDetail: (repoRes.stderr || repoRes.error?.message || "").trim(),
  };
}

function findOpenPrForBranch(branch) {
  const res = runCommand("gh", [
    "pr",
    "list",
    "--repo",
    REPO_SLUG,
    "--head",
    branch,
    "--state",
    "open",
    "--json",
    "number,url,title,isDraft",
  ]);
  if (!res.ok) {
    throw new Error(`Failed to list open PRs for '${branch}': ${(res.stderr || "").trim()}`);
  }
  const prs = JSON.parse(res.stdout || "[]");
  return Array.isArray(prs) && prs.length > 0 ? prs[0] : null;
}

async function runDryRun(root, opts) {
  const currentBranch = getCurrentBranch(root) || "(detached HEAD)";
  const plannedBranch =
    opts.branch || (currentBranch === "main" || currentBranch === "(detached HEAD)" ? formatTimestampBranch() : currentBranch);

  console.log("=== submit-github DRY RUN ===");
  console.log(`Current branch : ${currentBranch}`);
  console.log(`Planned branch : ${plannedBranch}`);
  console.log(`Target repo    : ${REPO_SLUG}`);
  console.log(`Merge method   : ${opts.mergeMethod}${opts.draft ? " (skipped: --draft)" : opts.noMerge ? " (skipped: --no-merge)" : ""}`);
  console.log("");

  const preCheck = runPreSubmitChecks({ root, skipAudit: opts.skipAudit });
  console.log("");

  const ghEnv = checkGhEnvironment();
  console.log(`[${ghEnv.authOk ? "PASS" : "FAIL"}] gh auth status`);
  if (!ghEnv.authOk && ghEnv.authDetail) {
    console.log(`       ${ghEnv.authDetail.split(/\r?\n/)[0]}`);
  }
  console.log(
    `[${ghEnv.repoOk ? "PASS" : "FAIL"}] gh repo view ${REPO_SLUG} -> ${
      ghEnv.repoInfo?.url || ghEnv.repoDetail || "unavailable"
    }`,
  );

  let openPr = null;
  if (ghEnv.authOk && ghEnv.repoOk && currentBranch !== "main" && currentBranch !== "(detached HEAD)") {
    try {
      openPr = findOpenPrForBranch(currentBranch);
      console.log(
        openPr
          ? `[INFO] Existing open PR for '${currentBranch}': #${openPr.number} (${openPr.url})`
          : `[INFO] No existing open PR for '${currentBranch}'`,
      );
    } catch (err) {
      console.log(`[WARN] Could not query open PRs: ${err.message}`);
    }
  }

  console.log("\nPlanned steps (not executed in --dry-run):");
  if (currentBranch === "main" || currentBranch === "(detached HEAD)" || (opts.branch && opts.branch !== currentBranch)) {
    console.log(`  1. Create/switch to branch '${plannedBranch}'`);
  } else {
    console.log(`  1. Stay on working branch '${plannedBranch}'`);
  }
  console.log("  2. Run full pre-submit-check (origin, hygiene, pnpm build, pnpm check if present, pnpm audit --prod --audit-level=high)");
  console.log("  3. Stage all changes (git add -A), re-run hygiene scan, and commit if staged changes exist");
  console.log(`  4. Push working branch: git push -u origin ${plannedBranch}`);
  console.log(
    openPr
      ? `  5. Reuse open PR #${openPr.number} (${openPr.url})`
      : `  5. Create PR against main from '${plannedBranch}' on ${REPO_SLUG}${opts.draft ? " (--draft)" : ""}`,
  );
  console.log(`  6. Watch CI checks (gh pr checks <num> --repo ${REPO_SLUG} --watch --interval 10) and verify mergeable state`);
  console.log(
    opts.draft
      ? "  7. Stop after checks because --draft is set (draft PRs are not merged)"
      : opts.noMerge
        ? "  7. Stop after checks because --no-merge is set (PR left open for review)"
        : `  7. Merge PR (--${opts.mergeMethod}) and fetch origin/main (no production deploy)`,
  );

  const ok = preCheck.ok && ghEnv.authOk && ghEnv.repoOk;
  process.exit(ok ? 0 : 1);
}

async function waitForPrChecks(prNumber, headSha) {
  // Wait for GitHub Actions to register check runs for the current HEAD commit on the PR.
  let registered = false;
  for (let attempt = 0; attempt < 18; attempt++) {
    const checkRunsRes = runCommand("gh", [
      "api",
      `repos/${REPO_SLUG}/commits/${headSha}/check-runs`,
    ]);
    if (checkRunsRes.ok) {
      try {
        const data = JSON.parse(checkRunsRes.stdout || "{}");
        if (Number(data.total_count || 0) > 0) {
          registered = true;
          break;
        }
      } catch {
        // Ignore transient parse issues during initial registration poll.
      }
    }
    await sleep(5000);
  }

  if (!registered) {
    throw new Error(`No CI check runs were registered for commit ${headSha} (PR #${prNumber}) within 90s.`);
  }

  const watchRes = runCommand(
    "gh",
    [
      "pr",
      "checks",
      String(prNumber),
      "--repo",
      REPO_SLUG,
      "--watch",
      "--interval",
      "10",
    ],
    { stdio: "inherit" },
  );

  if (!watchRes.ok) {
    throw new Error(`PR #${prNumber} checks failed or did not complete cleanly.`);
  }

  const listRes = runCommand("gh", [
    "pr",
    "checks",
    String(prNumber),
    "--repo",
    REPO_SLUG,
    "--json",
    "name,state,bucket,link",
  ]);
  if (!listRes.ok) {
    throw new Error(`Failed to fetch PR #${prNumber} check summary: ${(listRes.stderr || "").trim()}`);
  }
  const checks = JSON.parse(listRes.stdout || "[]");
  const badChecks = (Array.isArray(checks) ? checks : []).filter(
    (c) => c.bucket !== "pass" && c.bucket !== "skipping",
  );
  if (badChecks.length > 0) {
    const names = badChecks.map((c) => `${c.name}(${c.bucket}/${c.state})`).join(", ");
    throw new Error(`PR #${prNumber} has non-passing checks: ${names}`);
  }
  return Array.isArray(checks) ? checks : [];
}

async function waitForMergeableState(prNumber) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const viewRes = runCommand("gh", [
      "pr",
      "view",
      String(prNumber),
      "--repo",
      REPO_SLUG,
      "--json",
      "mergeable,mergeStateStatus,isDraft,url,headRefOid",
    ]);
    if (!viewRes.ok) {
      throw new Error(`Failed to inspect PR #${prNumber}: ${(viewRes.stderr || "").trim()}`);
    }
    const pr = JSON.parse(viewRes.stdout);
    if (pr.mergeable !== "UNKNOWN" && pr.mergeStateStatus !== "UNKNOWN") {
      return pr;
    }
    await sleep(3000);
  }

  const finalRes = runCommand("gh", [
    "pr",
    "view",
    String(prNumber),
    "--repo",
    REPO_SLUG,
    "--json",
    "mergeable,mergeStateStatus,isDraft,url,headRefOid",
  ]);
  if (!finalRes.ok) {
    throw new Error(`Failed to inspect PR #${prNumber}: ${(finalRes.stderr || "").trim()}`);
  }
  return JSON.parse(finalRes.stdout);
}

async function runConfirm(root, opts) {
  assertOriginIsAleksiBlog(root);

  const ghEnv = checkGhEnvironment();
  if (!ghEnv.authOk) {
    throw new Error(`GitHub CLI is not authenticated: ${ghEnv.authDetail}`);
  }
  if (!ghEnv.repoOk) {
    throw new Error(`Unable to verify GitHub repository ${REPO_SLUG}: ${ghEnv.repoDetail}`);
  }

  // 1. Ensure we are on a non-main working branch
  let branch = getCurrentBranch(root);
  if (branch === "main" || branch === "master" || !branch) {
    const target = opts.branch || formatTimestampBranch();
    if (localBranchExists(root, target)) {
      runCommand("git", ["-C", root, "checkout", target], { throwOnError: true });
    } else {
      runCommand("git", ["-C", root, "checkout", "-b", target], { throwOnError: true });
    }
    branch = target;
    console.log(`[INFO] Switched to working branch '${branch}'`);
  } else if (opts.branch && opts.branch !== branch) {
    if (localBranchExists(root, opts.branch)) {
      runCommand("git", ["-C", root, "checkout", opts.branch], { throwOnError: true });
    } else {
      runCommand("git", ["-C", root, "checkout", "-b", opts.branch], { throwOnError: true });
    }
    branch = opts.branch;
    console.log(`[INFO] Switched to working branch '${branch}'`);
  } else {
    console.log(`[INFO] Using working branch '${branch}'`);
  }

  if (branch === "main" || branch === "master") {
    throw new Error("Safety abort: refusing to operate on protected main branch.");
  }

  // 2. Full pre-submit-check (audit strictly enabled)
  const preCheck = runPreSubmitChecks({ root, skipAudit: false });
  if (!preCheck.ok) {
    throw new Error("Pre-submit checks failed; aborting before staging/pushing.");
  }

  // 3. Stage changes, re-run scanRepoHygiene, and commit if staged changes exist
  runCommand("git", ["-C", root, "add", "-A"], { throwOnError: true });
  const stagedHygiene = scanRepoHygiene(root);
  if (!stagedHygiene.ok) {
    const summary = stagedHygiene.issues.map((i) => `${i.file} [${i.rule}]`).join(", ");
    throw new Error(`Staged hygiene scan failed; aborting commit: ${summary}`);
  }

  const diffCachedQuiet = runCommand("git", ["-C", root, "diff", "--cached", "--quiet"]);
  if (diffCachedQuiet.status === 1) {
    const namesRes = runCommand("git", ["-C", root, "diff", "--cached", "--name-only"]);
    const changedFiles = namesRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const commitMsg = opts.message || generateConventionalCommit(changedFiles);
    runCommand("git", ["-C", root, "commit", "-m", commitMsg], { throwOnError: true, stdio: "inherit" });
    console.log(`[INFO] Committed staged changes: ${commitMsg}`);
  } else if (diffCachedQuiet.status === 0) {
    console.log("[INFO] No staged working-tree changes to commit.");
  } else {
    throw new Error(`git diff --cached --quiet failed: ${(diffCachedQuiet.stderr || "").trim()}`);
  }

  // Ensure there is at least one commit ahead of origin/main before pushing/PRing
  runCommand("git", ["-C", root, "fetch", "origin", "main"], { throwOnError: true });
  const aheadRes = runCommand("git", ["-C", root, "rev-list", "--count", "origin/main..HEAD"], {
    throwOnError: true,
  });
  const aheadCount = Number(aheadRes.stdout.trim() || "0");
  if (aheadCount === 0) {
    throw new Error(`Branch '${branch}' has 0 commits ahead of origin/main; nothing to submit.`);
  }

  // 4. Push working branch (never main, never force)
  console.log(`[RUN ] Pushing branch '${branch}' to origin...`);
  runCommand("git", ["-C", root, "push", "-u", "origin", branch], {
    throwOnError: true,
    stdio: "inherit",
  });

  // 5. Reuse open PR or create a new one
  let pr = findOpenPrForBranch(branch);
  if (pr) {
    console.log(`[INFO] Reusing existing open PR #${pr.number}: ${pr.url}`);
  } else {
    const subjectRes = runCommand("git", ["-C", root, "log", "-1", "--pretty=%s"], {
      throwOnError: true,
    });
    const prTitle = opts.title || subjectRes.stdout.trim();
    const prBody = buildPrBody(root, branch);
    const createArgs = [
      "pr",
      "create",
      "--repo",
      REPO_SLUG,
      "--base",
      "main",
      "--head",
      branch,
      "--title",
      prTitle,
      "--body",
      prBody,
    ];
    if (opts.draft) createArgs.push("--draft");

    const createRes = runCommand("gh", createArgs, { throwOnError: true });
    console.log(`[INFO] Created PR: ${createRes.stdout.trim()}`);
    pr = findOpenPrForBranch(branch);
    if (!pr) {
      throw new Error(`PR was created for '${branch}' but could not be re-queried via gh pr list.`);
    }
  }

  // 6. Watch CI checks for current HEAD & verify mergeable state
  const headShaRes = runCommand("git", ["-C", root, "rev-parse", "HEAD"], { throwOnError: true });
  const headSha = headShaRes.stdout.trim();
  console.log(`[RUN ] Watching CI checks for PR #${pr.number} (HEAD ${headSha.slice(0, 12)})...`);
  const checks = await waitForPrChecks(pr.number, headSha);
  const prState = await waitForMergeableState(pr.number);

  if (prState.isDraft || opts.draft || opts.noMerge) {
    const reason = prState.isDraft || opts.draft ? "--draft" : "--no-merge";
    console.log(`\n=== Submission Summary (PR Open: ${reason}) ===`);
    console.log(`PR URL        : ${prState.url || pr.url}`);
    console.log(`Checks        : ${checks.map((c) => `${c.name}=${c.bucket}`).join(", ") || "none"}`);
    console.log(`Merge         : skipped (${reason})`);
    console.log("Deploy        : NOT run (production deployment requires deploy-ecs.mjs --confirm)");
    return;
  }

  if (prState.mergeable !== "MERGEABLE") {
    throw new Error(
      `PR #${pr.number} is not mergeable (mergeable=${prState.mergeable}, mergeStateStatus=${prState.mergeStateStatus}).`,
    );
  }
  if (!["CLEAN", "HAS_HOOKS"].includes(prState.mergeStateStatus)) {
    throw new Error(
      `PR #${pr.number} mergeStateStatus is '${prState.mergeStateStatus}' (expected CLEAN or HAS_HOOKS).`,
    );
  }

  // 7. Merge PR, delete remote working branch safely, and fetch origin/main (never deploy production)
  console.log(`[RUN ] Merging PR #${pr.number} (--${opts.mergeMethod})...`);
  runCommand(
    "gh",
    [
      "pr",
      "merge",
      String(pr.number),
      "--repo",
      REPO_SLUG,
      `--${opts.mergeMethod}`,
    ],
    { throwOnError: true, stdio: "inherit" },
  );
  runCommand("git", ["-C", root, "push", "origin", "--delete", branch]);

  const mainSha = getOriginMainSha(root, { fetch: true });
  const mergedViewRes = runCommand("gh", [
    "pr",
    "view",
    String(pr.number),
    "--repo",
    REPO_SLUG,
    "--json",
    "url,mergeCommit",
  ]);
  let mergeCommitSha = mainSha;
  let prUrl = prState.url || pr.url;
  if (mergedViewRes.ok) {
    try {
      const mergedInfo = JSON.parse(mergedViewRes.stdout);
      if (mergedInfo?.mergeCommit?.oid) mergeCommitSha = mergedInfo.mergeCommit.oid;
      if (mergedInfo?.url) prUrl = mergedInfo.url;
    } catch {
      // Fallback to origin/main SHA.
    }
  }

  console.log("\n=== Submission Summary ===");
  console.log(`PR URL        : ${prUrl}`);
  console.log(`Merge Commit  : ${mergeCommitSha}`);
  console.log(`origin/main   : ${mainSha}`);
  console.log(`Checks        : ${checks.map((c) => `${c.name}=${c.bucket}`).join(", ") || "passed"}`);
  console.log("Deploy        : NOT run (run deploy-ecs.mjs --confirm separately for Stage 2)");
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
    console.error(`submit-github error: ${err.message}`);
    process.exit(1);
  }
}
