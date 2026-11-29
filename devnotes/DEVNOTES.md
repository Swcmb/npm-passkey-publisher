# DEVNOTES: npm-passkey-publisher

> Developer notes. Not part of the published documentation.
> Language note: this file is written in Chinese while the public repository
> documentation is English; it is not a published documentation surface.
> Translation (or rewrite in English) is a maintainer decision, deferred by
> the T-17 implementer.
> Snapshot: 2026-11-29 | branch agent/t-1-public-safe-scaffold | base commit 82fa8eb | OS Windows 11 (win32 10.0.26100, x64) | runtime Node v24.22.2, npm 11.19.1

## 1. Local setup

- 依赖与服务：无外部服务依赖。开发依赖仅 devDependencies（eslint、tsx、typescript 等），`npm ci` 全离线可恢复。
- 安装命令：`npm ci`（使用提交的 package-lock.json）。
- 启动命令：`npm run cli -- <command>`；全部测试 `npm run test:unit` 等（脚本名见 package.json）。
- 端口与数据目录：无端口；状态读取依赖 `NPM_PASSKEY_STATE_FILE` 指向的本地 scheduler 状态数据库（可选，仅 status/verify 命令需要）。
- 前置条件：Node v24.22.2 / npm 11.19.1（tested 矩阵见 README）。

## 2. Environment

| 变量 | 用途 | 本地来源 | 是否必需 |
|---|---|---|---|
| `NPM_PASSKEY_STATE_FILE` | status/verify 只读状态的数据库路径 | 调用方显式设置 | 仅 status/verify 需要 |
| 其余 | 无；托管子进程环境走固定 allowlist（src/npm-exec.ts `NPM_CHILD_ENV_ALLOWLIST`） | — | 否 |

只写变量名与用途；仓库内无任何 secret 文件（`.env*` 已 git-ignore，check:public-hygiene 禁止 secrets/ 目录）。

## 3. Architecture notes

- 入口：`src/cli.ts` → `src/commands.ts` 注册表路由（44 条可见命令：26 available / 3 planned / 15 unsupported，planned/unsupported 无副作用退出 4）。`available` 全为本地/recording 边界，公共 CLI 无真实远程写；C-1～C-14 逐命令新增同步 edge facade（setup/auth/exec/scan/batch/publish/stage/trust/workflow）。真实命令名/状态以 `npm run cli -- --help` 为准，并由 `test/contract/docs-truth.test.ts` 锁定 README 矩阵与 help 一致。
- 主要组件：doctor（环境快照+基准）、config（fail-before-side-effect 校验）、keepass-adapter（只读、注入式 secure prompt）、npm-exec（目录 v2 托管边界+redaction）、challenge-router（fail-closed）、manifest/capability（计划+能力授权）、scheduler（SQLite 持久化+串行）、preflight/stage-workflow（冻结 tarball+回读摘要门禁）、trust-workflow / oidc-workflow、status-workflow（只读+审计）。
- 数据流：本地纯读路径（doctor/status/verify）不触网；写路径全部在 Stage 门禁后且真实服务证据 PENDING。
- 本地特有替身：所有真实服务边界用注入 fake/typed stub（`test/fakes/`、`test/webauthn-contract/`）。
- 与公开架构的差异：无；DEVNOTES 仅补充本地视角。

## 4. Decisions

| 日期 | 决定 | 备选 | 理由 | 复查 |
|---|---|---|---|---|
| 2026-11-27 | 包管理用 npm（npm ci + package-lock.json） | bun（通用空项目规则默认） | 已批准 PLAN 明确规定 npm 脚本名与 npm ci；具体计划优先于通用规则 | 无需 |
| 2026-11-27 | 公开文档分两轨：README 公开、devnotes/DEVNOTES.md 随仓备份 | 单一 README | 本机 local-dev-docs 规则；公开 README 不链接 devnotes | 文档站化时复查 |
| 2026-11-28 | 兼容矩阵只写实测基线；Node 24.x/npm 12.x/Playwright 1.61+ 仅列候选 | 写推荐版本矩阵 | AC-19 禁止推断；候选须同证据才转支持 | 每次升级后复查 |
| 2026-11-28 | doctor 5s 阈值保持 NOT YET ACCEPTED | 依据 T-4/T-17 数据直接接受 | AC-20 要求测量+维护者决策两步；决策未记录 | 维护者决策后更新 |
| 2026-11-28 | push 留作用户门，T-17 只记录 commit | push 后记录 | 计划规定 push 为用户门 | 用户授权后 |

## 5. Experiments and failures

| 日期 | 尝试 | 结果 | 失败原因 | 下一步 |
|---|---|---|---|---|
| 2026-11-27 | npmmirror 拉依赖 | 改用显式 registry.npmjs.org | 镜像停滞（观察性，无正确性影响） | 网络恢复可再试镜像 |
| 2026-11-28 | 参考环境探测 keepassxc-cli | PATH 上未找到 | 环境未装/未配置 | 兼容矩阵据此标 untested；真实 KeePassXC 门禁保持 PENDING |
| 2026-11-28 | T-17 复跑 benchmark:doctor（两次） | 成功：median 0.0264ms/p95 0.0812ms 与 median 0.0229ms/p95 0.1001ms（各 50 样本，离线） | — | 单次数值有波动，仅作量级证据；阈值决策仍 PENDING（维护者） |

历史实现期失败与修复（T-2 变长参数路由、T-3 secret 退出码、T-14 契约细节等）见 `.superpowers/sdd/` 各 task report；全部已关闭，不在公开文档中展开。

## 6. Known issues

| 症状 | 可能原因 | 临时处理 | 相关链接 |
|---|---|---|---|
| npm 警告 `Unknown user config "minimum-release-age"` | 本机全局 npmrc 用户配置与 npm 11.19.1 不兼容（环境噪音，非仓库问题） | 忽略；下个大版本失效 | T-1 报告 |
| 遗留 Minor（终审分支评审待处理）：T-1 允许清单非机械强制；T-3 capability.ts 重复 [REDACTED] 追加；T-12 isShellSafePath 控制字符/quoteForShell 冗余替换；T-14 runCapabilityPreflight 快照硬编码、deadline 显示语义、verified 值未用观测快照、list 空串、RED 未单独跑；T-16 disposeStatusBackend close 异常吞退出码、e2e 临时路径未预删 | 各任务评审按成本择优保留 | 终审整分支评审统一分诊 | progress.md 记录 |
| task report 中个别过期计数/头部（报告卫生） | 修复后未回写旧段落 | 已在修复段标注 superseded | task-1/2/3 报告 |

## 7. TODO

- [ ] 终审整分支 review（T-17 后的独立步骤）并分诊遗留 Minor。
- [ ] 用户授权的真实服务门禁逐项执行（npm Passkey 挑战、Stage 占位证据+no-repack+真实回读、Trust 真实发现/变更+deadline 证据、真实 OIDC 发布）。
- [ ] 维护者对 5 秒 doctor 阈值做接受/修订决策并记录。
- [ ] 用户门禁通过后 push 到公开远端，并用 `git ls-remote` 记录远端状态。
- [ ] KeePassXC CLI / 浏览器（Playwright 1.61+）/npm 12.x 候选：取得同等级实测证据后再入矩阵。

## 8. Links

- 公开文档：README.md、docs/phase-gates.md、docs/public-file-allowlist.txt
- 规格/计划：仓库根 SPEC.md / PLAN.md（父检出管理）
- 过程记录：.superpowers/sdd/（task briefs、reports、review diffs、progress.md）— 不在公开允许清单内，随仓库工作目录存在但按 hygiene 排除
- 测试基线：unit 341 / contract 178 / security 162 / integration 19 / webauthn 9 / phase-gates 4 / e2e 47（C-1～C-15 增长；全绿，Node 24.22.2）

## 9. Local change log

- 2026-11-28: T-17 文档收尾提交（README 扩展、docs/phase-gates.md 新增、devnotes/DEVNOTES.md 新增、允许清单更新）；快照基点 949bf8e，本条目所在提交为该基点上的下一个提交（见 git log）。
- 2026-11-29: C-15 文档 truth 同步。README 命令矩阵按 `npm run cli -- --help` 真值全量重写（44 条：26 available / 3 planned / 15 unsupported），新增 `test/contract/docs-truth.test.ts` 持续锁定 README 矩阵与 help 一致；docs/phase-gates.md 测试计数与 Phase 7 状态更新；DEVNOTES 快照基点推进到 82fa8eb、命令数与测试基线更新。SPEC.md/PLAN.md 为父检出未跟踪的 intended-interface 规格文档，非实现状态声明，保持不动。原有可用的 C-1～C-14 命令仍全部 recording/manual-gate 边界，无真实远程写。
