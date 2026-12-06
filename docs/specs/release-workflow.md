# GitHub 提交与生产部署自动化规范

## 背景

项目已部署至阿里云 ECS（`https://aleksiz.com`），通过 Nginx + HTTPS + systemd + `deploy/release.sh` 运行。此前从 T3 Code / `gh` CLI 创建 PR 时遇到 HTTP 403，原因为本地同时存在 `origin`（`AJ1E/AleksiBlog`）与 `upstream`（`C2jeremy/kai-space`）两个远程，且未设置默认仓库，导致 `gh` 与 T3 Code 将无写权限的 `C2jeremy/kai-space` 识别为 PR 目标。此外，项目缺少跨会话、跨 Provider/模型一致执行的双阶段人工授权发布门禁与确定性脚本。

## 目标

- 修复 GitHub PR 403 权限目标问题，确保所有 GitHub 操作明确锁定 `AJ1E/AleksiBlog`。
- 建立严格的两阶段人工授权流程：
  - 阶段一仅在收到 `确认提交到 GitHub` 后执行本地检查、提交、推送工作分支、创建/复用 PR、等待 CI 并合并至 `main`。
  - 阶段二仅在收到 `确认部署` 后执行生产发布（默认通过本地受控 SSH `--mode ssh` 部署，保留 GitHub Actions `workflow_dispatch` 作为暂不启用的备选）、健康与 HTTPS/静态资源检查及失败自动回滚。
- 通过 `AGENTS.md`、跨 Provider 指令文件、`t3.json` 快捷操作与确定性 Node 脚本固化流程，避免新会话漂移和重复消耗大量模型额度。

## 范围

会改：

- Git 远程命名与 `gh` 默认仓库配置（将原 `upstream` 重命名为 `kai-space`，设置 `gh repo set-default origin`）。
- `scripts/release/` 下的确定性发布、检查、提交、部署与线上验证脚本。
- `.github/workflows/deploy.yml` 与 `deploy/ecs-remote-deploy.sh`（复用现有 `/usr/local/sbin/aleksiz-release`）。
- 根目录 `AGENTS.md`、`t3.json`、跨 Provider 指针文件（`CLAUDE.md`、`GEMINI.md`）与 `docs/release-runbook.md`。

不会改：

- 不重构 Astro SSR / 内容集合 / React islands / Node helper / BFF 四层架构。
- 不修改现有业务页面、内容文章、Nginx 站点逻辑或现有 `/usr/local/sbin/aleksiz-release` 核心发布机制。
- 不在本次变更中正式提交推送 `main` 或执行生产服务器部署。
- 不在仓库、脚本或文档中写入任何密码、私钥、Token 或真实服务器 IP。

## 方案

1. **修复 403 目标错配**：将 `upstream` 重命名为 `kai-space` 并执行 `gh repo set-default origin`；所有脚本和文档均显式传参 `--repo AJ1E/AleksiBlog`。
2. **确定性脚本**：在 `scripts/release/` 实现共享校验/脱敏扫描、提交前检查、受门禁的 GitHub 提交脚本、受门禁的生产部署编排脚本，以及线上只读巡检脚本；所有变更操作必须显式传入 `--confirm` 才能执行，支持 `--dry-run`。
3. **部署策略选择**：默认采用本地受控 SSH 自动部署（`--mode ssh`，通过本机 `~/.ssh/config` 别名 `aleksiz-ecs` 调用 `deploy/ecs-remote-deploy.sh` 与既有 `/usr/local/sbin/aleksiz-release`），保持 ECS 22 端口仅对可信源 IP 开放且不在 GitHub 存放 ECS 凭据；同时在仓库保留仅手动触发的 `.github/workflows/deploy.yml`（`workflow_dispatch`）作为暂未启用的备选方案。
4. **跨会话与多 Agent 规则**：在 `AGENTS.md`、`CLAUDE.md`、`GEMINI.md` 中固化双阶段触发词与多 Agent 分工边界（子 Agent 禁止合并 `main` 或部署生产），并在 `t3.json` 中提供安全快捷操作（`runOnSettle: false`）。

## 安全与隐私

- `.github/workflows/deploy.yml` 使用最小权限 `permissions: { contents: read }` 与 `environment: production`，仅通过 GitHub Secrets 注入 SSH 凭据，临时私钥写入 `$RUNNER_TEMP` 并在 `always()` 步骤清理，绝不打印到日志或摘要。
- `scripts/release/common.mjs` 在提交前强制扫描 `.env`、密钥文件、本地缓存、数据库及常见凭据模式，拒绝暂存或提交敏感内容。
- 部署后验证确认 `https://aleksiz.com/` 正常、匿名 `POST /api/notes/sync` 返回 `401` 且 `4322`/`8787`/`8788`/`8789` 端口不对公网开放。

## 验收标准

- `gh repo view --json nameWithOwner` 与 `gh pr list` 默认指向 `AJ1E/AleksiBlog`。
- `node scripts/release/submit-github.mjs --dry-run`、`node scripts/release/deploy-ecs.mjs --dry-run` 与 `node scripts/release/verify-site.mjs` 通过，且未对仓库或生产环境产生副作用。
- `pnpm build`（设置 `ASTRO_TELEMETRY_DISABLED=1`）通过，`git diff` 不包含任何敏感信息。
