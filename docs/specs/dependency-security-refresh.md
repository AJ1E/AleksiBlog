# 生产依赖安全更新

## 背景

上线前 `pnpm audit --prod` 发现 Astro、sharp、postcss、nanoid、js-yaml 和 svgo 依赖链存在已知漏洞。项目安全基线要求高危漏洞处理完毕后才能发布。

## 目标

- 在不改变 Astro SSR、React islands、内容集合和 BFF 架构的前提下，升级到包含安全修复的兼容版本。
- 使用锁文件安装，避免盲目批量修复。
- 通过构建、生产依赖审计和主页/日历模块冒烟检查。

## 范围

- 直接依赖及其锁文件中的 Astro、官方 Astro 集成和受影响传递依赖。
- 不改动认证、helper 端口、部署拓扑或业务功能。

## 验收

- `corepack pnpm install --frozen-lockfile` 通过。
- `corepack pnpm build` 通过。
- `corepack pnpm audit --prod` 无高危或中危漏洞。
- 本地首页和日历模块可访问，节气名称保持中文，工作区不包含敏感信息。
