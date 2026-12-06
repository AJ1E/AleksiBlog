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

- `pnpm install --frozen-lockfile` 通过。
- `ASTRO_TELEMETRY_DISABLED=1 pnpm build` 通过。
- `pnpm audit --prod` 无已知漏洞（`0` Critical / High / Moderate / Low）。
- 本地首页、文章、笔记、项目与关键 BFF/SSR 路由可访问，工作区不包含敏感信息。

## 2026-12 依赖安全升级记录

- **直接依赖升级**：`astro` `^7.2.2` -> `^7.4.14`、`@astrojs/node` `^11.1.2` -> `^11.1.15`、`@astrojs/mdx` `^7.0.5` -> `^8.1.6`、`@astrojs/react` `^6.0.2` -> `^6.0.6`、`@astrojs/markdown-remark` `7.2.2` -> `7.3.10`（保留 `astro.config.mjs` 中显式 `unified()` 处理器）。
- **定向 `pnpm.overrides`（共 11 项）**：保留既有 `nanoid` `^3.3.18` 与 `postcss` `^8.5.23`，更新 `sharp` `^0.35.5`、`js-yaml` `^4.3.2`、`svgo` `^4.1.0`，并新增 `@astrojs/react>devalue` `^5.9.3`、`browserslist@4` `^4.28.7`、`baseline-browser-mapping@2` `^2.11.0`、`source-map-js@1` `^1.2.2`、`@astrojs/react>vite` `^8.1.6`、`smol-toml` `^1.9.1`。
- **结果**：`pnpm audit --prod` 生产依赖漏洞从 33 项（1 Critical, 15 High, 13 Moderate, 4 Low）清零为 0 项。
