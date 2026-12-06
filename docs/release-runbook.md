# 生产发布与回滚操作手册（Release Runbook）

本手册用于规范本仓库（`AJ1E/AleksiBlog`，生产域名 `https://aleksiz.com`）的日常发布流程、一次性环境配置、快捷脚本与回滚步骤。所有发布操作严格遵循**两阶段人工确认门禁**。

## 1. 两阶段人工确认触发词

未经用户明确输入对应指令，任何会话或 Agent 均不得自动提交合并 `main` 或部署生产：

1. **阶段一：`确认提交到 GitHub`**
   - 执行提交前检查（`pnpm build`、`pnpm audit --prod`、敏感信息扫描、Git 状态与远程校验）。
   - 提交变更并推送到工作分支，创建或复用指向 `AJ1E/AleksiBlog` (`origin`) `main` 的 PR。
   - 等待 `.github/workflows/verify.yml`（`Verify`）CI 通过后合并到 `main`。
2. **阶段二：`确认部署`**
   - 仅在 `main` 上目标 commit 已通过 `Verify` CI 后触发。
   - **默认采用本地 SSH 自动部署（`--mode ssh`）**：通过本机 `~/.ssh/config` 别名 `aleksiz-ecs` 执行 `deploy/ecs-remote-deploy.sh` 并复用 `/usr/local/sbin/aleksiz-release`，保持 ECS 22 端口仅对可信 IP 开放，不在 GitHub 存放 ECS 凭据。
   - `.github/workflows/deploy.yml`（`workflow_dispatch` / `--mode workflow`）暂不启用，仅作备选保留。
   - 部署后自动执行 `https://aleksiz.com` 外网连通性、静态资源与 BFF 权限校验。

> 严禁将 `kai-space` / `upstream`（`C2jeremy/kai-space`）作为 PR 或推送目标，也严禁直接 force-push `main` 或跳过 CI。

## 2. 一次性初始化配置

### 方式 A：本地受控 SSH 自动部署（当前默认，`--mode ssh`）

1. 在**本机** `~/.ssh/config` 配置 `aleksiz-ecs` 别名（已配置完成；不要将真实 IP 或私钥路径写入仓库）：

```sshconfig
Host aleksiz-ecs
  HostName <ECS_HOST>
  User <ECS_USER>
  IdentityFile ~/.ssh/<your_deploy_key>
  IdentitiesOnly yes
```

2. （可选但推荐）在 GitHub `Settings -> Branches` 为 `main` 开启分支保护：要求 PR、禁止 force-push、要求 `Verify` 状态检查通过。

### 方式 B：GitHub Actions `workflow_dispatch`（暂不启用，备选）

若未来需要改用云端 `workflow_dispatch`（`.github/workflows/deploy.yml`），再按需完成：
1. 在 GitHub 仓库 `Settings -> Environments` 创建 `production` 环境（建议开启 `Required reviewers` 并限制仅 `main` 分支可部署）。
2. 在 `production` 环境中配置 Secrets（切勿写入仓库文件）：`ECS_HOST`、`ECS_USER`、`ECS_SSH_KEY`、`ECS_SSH_KNOWN_HOSTS`，并确保对应 Runner 可访问 ECS SSH 端口。

## 3. 确定性脚本与 `t3.json` 快捷操作

- **提交前本地检查**：`node scripts/release/pre-submit-check.mjs`（快速跳过 audit 可加 `--skip-audit`）
- **阶段一预演 / 执行**：
  - 预演：`node scripts/release/submit-github.mjs --dry-run`
  - 确认执行（需先收到 `确认提交到 GitHub`）：`node scripts/release/submit-github.mjs --confirm`
- **阶段二预演 / 执行**：
  - 预演（默认 `--mode ssh`）：`node scripts/release/deploy-ecs.mjs --dry-run`
  - 本地 SSH 部署（默认，需先收到 `确认部署`）：`node scripts/release/deploy-ecs.mjs --confirm`
  - GitHub Actions 部署（备选，需先配置 Secrets 并收到 `确认部署`）：`node scripts/release/deploy-ecs.mjs --mode workflow --confirm`
- **线上只读验证**：`node scripts/release/verify-site.mjs --base-url https://aleksiz.com`

`t3.json` 已预置安全快捷按钮（全部 `runOnWorktreeCreate: false`、`runOnSettle: false`，不会自动发布）：
- `dev`：启动本地开发服务器（`http://localhost:4321`）
- `build`：`pre-submit-check.mjs --skip-audit`
- `pre-submit-dry-run`：`submit-github.mjs --dry-run`
- `deploy-dry-run`：`deploy-ecs.mjs --dry-run`
- `verify-prod`：`verify-site.mjs --base-url https://aleksiz.com`

## 4. 自动回滚与手动回滚

### 自动回滚

- `deploy/ecs-remote-deploy.sh` 在切换 `/var/www/aleksiz/current` 软链前，会将旧版本路径写入 `/var/www/aleksiz/shared/.previous-release`。
- 切换后若 `.release-commit` 校验、`nginx -t`、systemd 服务状态、本地 `127.0.0.1:4322`（`/`、`/blog/`、`/notes/`）或 `https://aleksiz.com/` 探针任一项失败，脚本会自动切回 `.previous-release`、重启服务并退出非零状态。
- GitHub Actions `deploy.yml` 若在部署已启动后失败（含外网 `verify-site.mjs` 失败），会自动触发 `deploy/ecs-remote-deploy.sh --rollback`。

### 手动回滚

当线上发布后发现异常需要人工回退到上一版本时，通过受信任的 SSH 执行回滚脚本：

```bash
ssh aleksiz-ecs 'sudo -n bash -s -- --rollback' < deploy/ecs-remote-deploy.sh
```

（若使用 `root` 登录，将 `sudo -n bash` 改为 `bash`。）回滚完成后，执行线上校验确认恢复：

```bash
node scripts/release/verify-site.mjs --base-url https://aleksiz.com
```
