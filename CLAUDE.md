# Claude Code Project Entrypoint

Read `AGENTS.md` first — it is the single source of truth for project architecture, security gates, and release rules.
Also consult `docs/site-development-guide.md`, `docs/security-readiness.md`, and `docs/release-runbook.md` when working on structure, security, or deployment tasks.

## Release & GitHub Gates

- **Phase 1 trigger (`确认提交到 GitHub`)**: Only when the user explicitly gives this phrase may you run pre-submit checks, commit, push a working branch, create/reuse a PR to `AJ1E/AleksiBlog` (`origin`), wait for `Verify` CI, and merge to `main`.
- **Phase 2 trigger (`确认部署`)**: Only when the user explicitly gives this phrase may you trigger production deployment via `node scripts/release/deploy-ecs.mjs --confirm` (default local `--mode ssh` using `~/.ssh/config` alias `aleksiz-ecs`; `.github/workflows/deploy.yml` `--mode workflow` is paused/optional) and post-deploy verification.
- Never push directly to or force-push `main`, and never bypass the `Verify` CI workflow.
- Never target `kai-space` / `upstream` (`C2jeremy/kai-space`) for PRs, pushes, or `gh` commands; always target `AJ1E/AleksiBlog` (`origin`).
- Never write secrets, passwords, tokens, private keys, `.env` values, or real server IPs into repository files, logs, or replies.

## Subagent Restrictions

- Subagents may research, edit scoped files, and run local validation (`pnpm build`, dry-run checks).
- Subagents must NOT commit, push, create/merge PRs, merge into `main`, deploy/connect to production ECS, or edit `AGENTS.md` / governance docs unless explicitly authorized.
