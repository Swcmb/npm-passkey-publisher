# BLOCKED 拆解与持续交付基线（2026-11-30）

> 审计基线：`main` @ `832155b`，工作区仅 5 个本地参考文件 untracked；CI run `46330699326` success；
> Node v24.22.2 / npm 11.19.1；OCR v1.14.4 可用；运行时判定 **Non-DSH**（本地 `ocr` Delegation Mode）。
> 本文件按用户 2026-11-30 规则产出：重新审计 → 重新分类 → 逐功能七维拆解 → 本地先行 → 外部/授权边界挂起。

## 1. 纠偏：原“剩余 BLOCKED”清单的分类错误

| 原清单条目 | 原分类 | 纠正后分类 | 依据 |
|---|---|---|---|
| 公共 CLI opt-in 接线 | 真实外部资源，无法自动完成 | **实现阻塞 → 本轮实施** | `exec-edge.ts` 默认 recording runner；`createRealNpmPtyRunner` 已存在且 opt-in 集成测试通过。接线纯本地，零外部依赖 |
| Batch 真实执行器 | 真实外部资源，无法自动完成 | **实现阻塞 → 本轮实施** | `scheduler-edge.ts` 明确 `realExecution: 'PENDING'`；状态机/持久化已就绪，缺 executor 接线。用已验证的 PTY runner 可执行 catalog 只读命令 |
| 分发安装体系 | 真实外部资源，无法自动完成 | **实现阻塞 → 本轮实施** | `package.json` `private:true` 且无 `bin`；`tsconfig.json` `noEmit:true`。可构建 + pack + 本地安装验证，公开发布才需授权 |
| 真实 npm WebAuthn `authUrl`/`doneUrl` 观察 | 外部资源阻塞 | **外部资源阻塞 → REAL_SERVICE_PENDING** | 需真实 npm passkey-only 账号发起 challenge |
| 真实 KeePassXC passkey 读取/签名 | 外部资源阻塞 | **外部资源阻塞 + 用户授权阻塞 → BLOCKED_BY_USER_AUTHORIZATION** | 测试 KDBX 无 passkey 条目；用户已接受人工确认，不做静默 GUI 自动化 |
| Stage-first 真实闭环 / OIDC 真实发布 | 外部资源阻塞 | **外部资源阻塞 → REAL_SERVICE_PENDING** | 需 disposable 包 + GitHub repo + Trusted Publisher 配置 |
| npm 公开发布 | 外部资源阻塞 | **用户授权阻塞 → BLOCKED_BY_USER_AUTHORIZATION** | 公开发布是对外写操作 |

**规则**：实现阻塞立即开发；环境阻塞检测+注入+Fake 测试+保留真实入口；外部资源阻塞先完成全部代码/测试再挂起真实验收；用户授权阻塞只暂停真正需用户操作的步骤。不得把局部外部阻塞扩大为整个项目开发阻塞。

## 2. 七大重点功能七维拆解

状态标记：`NOT_IMPLEMENTED` / `IMPLEMENTED` / `LOCAL_TESTED` / `CONTRACT_TESTED` / `INTEGRATION_TESTED` / `REAL_SERVICE_PENDING` / `REAL_SERVICE_VERIFIED` / `BLOCKED_BY_USER_AUTHORIZATION`。

### 2.1 npm WebAuthn Challenge
- **实现**：`src/webauthn-headless-poc.ts`（`parseLauncherInvocation` / `observeWebOtpChallenge` / `adaptPasskeyCredential` / `runHeadlessCeremony`）；`src/webauthn-playwright-real.ts`（系统 Edge/Chrome 真实工厂）。
- **代码状态**：`INTEGRATION_TESTED`（真实 Edge 158 + Playwright Credentials 产生真实 ECDSA P-256 断言并验签通过；RP 页面由 `page.route()` 离线伪造）。
- **缺失接线**：无公共 CLI opt-in；`runNpmExec` 相关 flags 全 false。
- **本地可继续**：公共 CLI opt-in 开关 + challenge 观察入口 + 契约/集成测试。
- **外部依赖**：真实 npm `authUrl`/`doneUrl`。
- **用户授权边界**：真实账号 2FA challenge。
- **下一步 / 验证 / 标记**：CLI opt-in 接线 → `npm run test:contract && npm run test:integration` → 保持 `REAL_SERVICE_PENDING`。

### 2.2 KeePassXC Passkey Provider
- **实现**：`src/keepass-real-cli.ts`（keyfile-only 真实只读 CLI）；`src/auth-broker.ts`（RFC 6238 TOTP provider，仅适用于 TOTP 账号，非 passkey-only）。
- **代码状态**：keyfile-only 读 = `INTEGRATION_TESTED`；passkey 读取/签名 = `NOT_IMPLEMENTED`。
- **缺失接线**：无真实 passkey 条目适配；无 Browser Integration handshake。
- **本地可继续**：passkey adapter 接口与 fail-closed 测试；不伪造真实读取。
- **外部依赖**：含 passkey 的 KDBX 条目 + KeePassXC Browser Integration。
- **用户授权边界**：人工确认（用户已接受，不静默自动化 GUI）。
- **下一步 / 验证 / 标记**：接口 + 契约测试 → `npm run test:contract` → `BLOCKED_BY_USER_AUTHORIZATION`。

### 2.3 公共 CLI opt-in
- **实现**：仅 `auth keepass-read` 与 config `probeMode` 有 opt-in。
- **代码状态**：PTY runner / WebAuthn / OTP injection / batch executor **均无公共入口** = `NOT_IMPLEMENTED`。
- **缺失接线**：`exec-edge.ts` 默认 recording runner；`cli.ts` 无真实执行开关。
- **本地可继续**：全量接线 + 测试。**本轮首要任务。**
- **外部依赖**：无。
- **用户授权边界**：无（真实写操作仍需另行 opt-in + 授权）。
- **下一步 / 验证 / 标记**：加 `NPM_PASSKEY_REAL_EXEC` opt-in → 契约测试 → `LOCAL_TESTED`。

### 2.4 Batch Executor
- **实现**：`src/scheduler.ts` + `scheduler-store.ts`（状态机 + SQLite 持久化）；`scheduler-edge.ts` 写边界为 recording。
- **代码状态**：规划/持久化 = `CONTRACT_TESTED`；真实执行 = `NOT_IMPLEMENTED`（`realExecution: 'PENDING'`）。
- **缺失接线**：真实 executor 未接到 `batch run`；registry reconcile 无真实来源。
- **本地可继续**：executor 接口 + 用 PTY runner 执行 catalog 只读命令 + restart/resume 测试（restart/resume 已有集成测试）。
- **外部依赖**：真实 registry 写（仅真实验收阶段）。
- **用户授权边界**：真实写操作。
- **下一步 / 验证 / 标记**：executor 接线 → `npm run test:integration` → `CONTRACT_TESTED`。

### 2.5 Stage-first 发布闭环
- **实现**：`src/stage-workflow.ts` + `stage-edge.ts`（recording/trapping）；`preflight.ts` / `candidate.ts`（digest 冻结）。
- **代码状态**：工作流 = `CONTRACT_TESTED`；真实 Stage 生命周期 = `NOT_IMPLEMENTED`。
- **缺失接线**：真实 npm Stage CLI adapter（catalog 中 stage 条目全 unsupported，需真实 npm 行为证据）。
- **本地可继续**：adapter 接口 + fail-closed 契约测试；不虚构 npm 命令。
- **外部依赖**：disposable 包 + 真实 Stage 生命周期。
- **用户授权边界**：真实写操作。
- **下一步 / 验证 / 标记**：接口 + 契约测试 → `CONTRACT_TESTED` → `REAL_SERVICE_PENDING`。

### 2.6 Trusted Publisher / OIDC
- **实现**：`src/oidc-workflow.ts`（YAML 生成 + 静态策略检查）；`workflow-edge.ts` 只返回 YAML 字符串，不写文件。
- **代码状态**：生成器 = `LOCAL_TESTED` + `CONTRACT_TESTED`；文件写入 = `NOT_IMPLEMENTED`；真实 OIDC = `NOT_IMPLEMENTED`。
- **缺失接线**：`--output` 写文件路径 + 路径安全校验；CI 验证；真实 OIDC run。
- **本地可继续**：workflow writer + 契约测试。
- **外部依赖**：GitHub repo + Trusted Publisher 配置 + OIDC Stage publish。
- **用户授权边界**：GitHub 配置与真实发布。
- **下一步 / 验证 / 标记**：writer 接线 → `npm run test:contract` → `LOCAL_TESTED` → `REAL_SERVICE_PENDING`。

### 2.7 npm 分发安装体系
- **实现**：无。`package.json` `private:true`、无 `bin`；`tsconfig.json` `noEmit:true`。
- **代码状态**：`NOT_IMPLEMENTED`。
- **缺失接线**：build 配置、bin 入口、`files` 白名单、pack/安装/启动/卸载验证。
- **本地可继续**：全部构建与本地安装验证。
- **外部依赖**：npm registry 公开发布（仅发布阶段）。
- **用户授权边界**：公开发布。
- **下一步 / 验证 / 标记**：build + bin + pack + 本地安装 → `LOCAL_TESTED` → `BLOCKED_BY_USER_AUTHORIZATION`。

## 3. 统一状态标记总表

| 功能 | 当前 | 本轮目标 | 真实验收 |
|---|---|---|---|
| npm WebAuthn Challenge | INTEGRATION_TESTED（伪造 RP） | CLI opt-in 接线 | REAL_SERVICE_PENDING |
| KeePassXC Passkey Provider | 部分 INTEGRATION_TESTED | adapter 接口 | BLOCKED_BY_USER_AUTHORIZATION |
| 公共 CLI opt-in | NOT_IMPLEMENTED | LOCAL_TESTED | — |
| Batch Executor | NOT_IMPLEMENTED | CONTRACT_TESTED | REAL_SERVICE_PENDING |
| Stage-first 闭环 | NOT_IMPLEMENTED | CONTRACT_TESTED | REAL_SERVICE_PENDING |
| Trusted Publisher / OIDC | LOCAL_TESTED | + writer LOCAL_TESTED | REAL_SERVICE_PENDING |
| 分发安装体系 | NOT_IMPLEMENTED | LOCAL_TESTED | BLOCKED_BY_USER_AUTHORIZATION |

## 4. 实施阶段

- **Phase A（本轮，纯本地）**：公共 CLI opt-in 接线 → Batch executor → OIDC workflow writer → 构建/bin/分发验证。
- **Phase B（本地适配）**：Challenge Observer / Passkey Provider 接口 / Registry Reader / Postcondition Verifier / 错误恢复。
- **Phase C（真实资源验收）**：仅在具备资源 + 授权后执行；无资源保持 `REAL_SERVICE_PENDING`。
- **Phase D（发布准备）**：pack / 本地安装 / 全局安装 / CLI 启动 / 升级卸载 / README 同步 / 安全审计。公开发布需授权。

## 5. 需用户授权或亲自操作的事项（不阻塞 Phase A/B）

1. 真实 npm passkey-only 账号发起 WebAuthn challenge，观察 `authUrl`/`doneUrl`。
2. 提供含 passkey 的 KDBX 条目，或确认人工确认流程。
3. 提供 disposable npm 包用于 Stage/Registry 真实写验收。
4. 提供测试 GitHub repo + 配置 Trusted Publisher 用于 OIDC 真实发布。
5. 明确授权 npm 包公开发布（版本、dist-tag、可见性）。

以上仅在进入 Phase C/D 时需要；未授权前相关功能一律保持 PENDING/BLOCKED，不伪造完成。
