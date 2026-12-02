# npm-passkey-publisher

[English](#english) | [简体中文](#简体中文) | [Command reference / 命令参考](#command-reference--命令参考)

---

## English

**A CLI-first npm authentication broker and release orchestration toolkit.**

npm-passkey-publisher connects the npm CLI, local authentication tools, package preflight, Stage publishing, batch release planning, Trusted Publisher configuration, and GitHub Actions OIDC workflows. It is designed to make npm release operations explicit, auditable, and fail-closed.

> **Status: experimental, with real-service-verified release paths.** Version `0.1.1` is published on npm. Real npm Passkey-gated operations, Batch Stage Approve, and GitHub-hosted OIDC direct publishing have been exercised. The project is not a fully unattended Passkey authenticator or a universal npm command wrapper.

### What it implements

| Area | Implemented capability | Actual boundary |
| --- | --- | --- |
| CLI and local configuration | Typed command registry, help, configuration validation, local setup, status and verification reports | Local behavior and contract-tested boundaries |
| Environment inspection | Offline-by-default doctor; optional bounded local probes for Node.js, npm, KeePassXC CLI, browser and Git | Local process probes; no credential or Registry access |
| Package preflight | Reads package metadata and Git information, runs native npm pack dry-run, produces sanitized candidate evidence | Local preflight; Registry availability is not inferred |
| npm authentication | Real npm command execution through PTY/ConPTY; observes npm Web OTP `authUrl`, opens a system browser, and lets npm complete its own `doneUrl` polling | Real service verified; the Passkey confirmation is performed by a person |
| KeePassXC | Injectable adapter and real keyfile-only `keepassxc-cli` read against a local KDBX database | Keyfile-only read verified; no programmatic Passkey signing API |
| Stage publishing | Real Stage read paths and human-confirmed Stage publish/approve/reject through the explicit npm challenge route | Real npm operations verified; writes require the human Passkey ceremony |
| Batch | Manifest validation, canonical hashing, risk classification, SQLite-backed scheduler state, cancellation, read-only reconciliation, and a human-gated Stage Approve path | One real Batch Stage Approve completed with digest preflight and Registry read-back; not a general batch executor for arbitrary npm writes |
| Trusted Publisher | Trust workflow planning, read-only Trust discovery adapter, and real Trust creation through npm's challenge flow | Trust creation was verified; the CLI's apply/revoke paths remain guarded |
| GitHub OIDC | Generates least-privilege Stage-only or explicit direct-publish workflow YAML with 9 static policy checks | Both OIDC Stage publishing and OIDC direct publishing have real hosted-run evidence |
| Distribution | npm package metadata, build/prepack, public-file allowlist, and executable bin | Public npm package `npm-passkey-publisher@0.1.1` |

### Authentication model

The real interactive npm challenge route is:

```text
NPM_PASSKEY_REAL_CHALLENGE=1
        |
        v
npm command -> PTY/ConPTY -> npm Web OTP authUrl
        |
        v
system Edge/Chrome -> user completes Passkey confirmation
        |
        v
npm polls its own doneUrl -> command completes
```

Example from a PowerShell session:

```powershell
$env:NPM_PASSKEY_REAL_CHALLENGE = "1"
$env:NPM_PASSKEY_CHALLENGE_BROWSER = "edge"
npm-passkey-publisher auth challenge -- stage approve <stage-id>
```

The tool starts the npm process, observes the real challenge URL, dispatches it to an installed browser, and waits for npm to finish its own challenge flow. The user completes the Passkey prompt in the configured authenticator. The tool does not export a KeePassXC private key, fabricate a WebAuthn assertion, capture an authentication token, or click through the Passkey confirmation.

### Publishing and OIDC

There are two verified publishing paths:

- **Manual Passkey path:** the tool runs the real npm command through `auth challenge --`. Stage publish and approval, Trust creation, and a public package release were exercised against npm with Registry read-back.
- **GitHub OIDC path:** after a package and its Trusted Publisher relationship have been configured, GitHub Actions can publish without a long-lived `NPM_TOKEN`. The direct workflow uses `npm publish --provenance` and least-privilege `contents: read` / `id-token: write` permissions.

Verified OIDC evidence:

| Flow | Evidence |
| --- | --- |
| Stage-only OIDC publish | GitHub-hosted run [46377122358](https://github.com/Swcmb/npm-passkey-publisher/actions/runs/46377122358) completed; npm staged `npm-passkey-publisher-test@0.1.1` and published provenance without `NPM_TOKEN`. A later Stage Approve still required a human Passkey confirmation. |
| Direct OIDC publish | GitHub-hosted run [46883877773](https://github.com/Swcmb/npm-passkey-publisher/actions/runs/46883877773) published `npm-passkey-publisher@0.1.1` with no `NPM_TOKEN`. Registry read-back confirmed version, `latest` tag, integrity, shasum and provenance attestation. |

`workflow generate` generates and checks a workflow template; it does not create an npm package, configure Trusted Publisher on npm, create a GitHub repository, or trigger a workflow. The real OIDC runs above were separately configured and executed on GitHub.

### Batch release model

The Batch subsystem provides:

- Manifest parsing, validation, canonical hash and risk classification.
- Approval capabilities bound to the manifest hash, operation set, candidate digest and expiry.
- Durable scheduler state in SQLite, cancellation of queued operations, and conservative handling of unknown outcomes.
- A bounded read-only executor for catalog-supported command shapes.
- A Batch-only human-gated capability for `npm stage approve <stage-id>`.

One real Batch Stage Approve was completed on 2026-12-02 for `@ianwusb/npm-passkey-smoke@0.0.2`. Before the human Passkey step, the tool checked the Stage ID, package, version, approved SHA-256 candidate digest, and the local tarball SHA-1 against the Registry-reported Stage shasum. The subsequent Registry read-back matched the local artifact's integrity and shasum.

This evidence proves that one Stage Approve path works end to end. It does not mean arbitrary npm write commands, Stage Reject, or every multi-package combination are batch-enabled. Unknown Stage Approve outcomes still require conservative manual reconciliation; the scheduler must never blindly replay a non-repeatable write.

### Security model

- Real npm challenge execution is opt-in. The default routes use local, recording, or trapping boundaries where a real external write is not explicitly enabled.
- The Passkey confirmation remains a human action in the system authenticator.
- The npm child process uses an argument array, a constrained environment, bounded execution and output redaction.
- Generic npm execution is an exact-shape allowlist, not an unrestricted shell.
- Unsupported and destructive command shapes are rejected.
- Batch write approval is bound to the reviewed manifest and artifact digest; Stage Approve also checks the Registry Stage metadata against the operator's local tarball.
- An unknown write outcome is not blindly retried.
- Trust revoke remains a separately controlled manual operation.

### Install

Requirements for the recorded reference environment:

- Windows 11 x64
- Node.js `24.22.2`
- npm `11.19.1`

Install the published CLI:

```bash
npm install --global npm-passkey-publisher@0.1.1
npm-passkey-publisher --help
```

Run from a source checkout:

```bash
git clone https://github.com/Swcmb/npm-passkey-publisher.git
cd npm-passkey-publisher
npm ci
npm run cli -- --help
npm run cli -- doctor
npm run cli -- config validate
npm run cli -- auth list
npm run cli -- auth test
npm run cli -- scan .
```

The package exposes the global executable `npm-passkey-publisher`. From a checkout, `npm run cli -- <args>` runs the TypeScript entry through tsx.

### Build and test

```bash
npm run build
npm run lint
npm run typecheck
npm run test:unit
npm run test:contract
npm run test:integration
npm run test:security
npm run test:webauthn:contract
npm run test:phase-gates
npm run test:e2e
npm run check:license
npm run check:public-hygiene
```

CI runs the repository's static and contract gate suite on hosted Linux, Windows and macOS runners. Real npm authentication, real Passkey confirmation, and live Registry writes are intentionally not performed by hosted CI. The macOS job is supplementary and non-blocking; native macOS Passkey/KeePassXC integration is not yet verified.

### Important limitations

- **No unattended Passkey confirmation.** The tool dispatches the browser and observes npm's challenge, but a person must complete the WebAuthn confirmation. The Windows UI Automation route is frozen and has no production driver.
- **New npm package bootstrap is not fully automated.** Initial package creation and the account-level Trusted Publisher setup still require the npm account owner's supported authorization flow. Once the package and Trust relationship exist, a configured GitHub OIDC workflow can publish unattended. The `publish bootstrap` command is currently a local planning workflow, not a remote package-creation operation.
- **KeePassXC signing is not programmatic.** KeePassXC's local KDBX read path is keyfile-only; password-bearing KDBX unlock is not implemented. The Passkey provider has no `sign()` API.
- **TOTP is not a substitute for Passkey.** The RFC 6238 provider and PTY OTP-injection bridge have contract/security coverage, but live npm TOTP integration is not verified. npm accounts using Passkeys receive a Web OTP/browser challenge, not a six-digit TOTP code.
- **The generic npm command catalog is intentionally partial.** It contains 23 entries / 24 exact argument shapes: 3 contract-supported shapes and 20 unsupported entries. See the catalog below.
- **Stage download has an npm 11.19.1 BOM issue.** The Batch Stage Approve preflight uses the Registry Stage shasum and the operator's local artifact digest instead of trusting the affected download response.
- **Trust management is conservative.** Trust creation was exercised through the real npm challenge route. General automated Trust mutation and automatic revoke are not provided; revoke is a manual gate.
- **Cross-platform evidence is incomplete.** Linux and Windows are covered by CI; macOS has a supplementary static CI job but no real KeePassXC/Passkey integration record.
- **This is an experimental release tool.** Review the security boundaries and test with a disposable package before using it for production releases.

### Project documentation

- [Architecture](docs/architecture.md)
- [Feature status](docs/feature-status.md)
- [Phase gates and real-service evidence](docs/phase-gates.md)
- [Implementation roadmap](docs/roadmap.md)
- [Passkey authentication architecture](project-context/specs/passkey-authentication-architecture-spec.md)

---

## 简体中文

**以 CLI 为核心的 npm 认证代理与发布编排工具。**

npm-passkey-publisher 将 npm CLI、本地认证工具、包发布预检、Stage 发布、批量发布计划、Trusted Publisher 配置和 GitHub Actions OIDC 工作流整合到一套可审计、默认失败关闭的发布工具中。

> **项目状态：实验性版本，部分发布链路已通过真实服务验收。** `0.1.1` 已发布到 npm。项目已经完成真实 npm Passkey 认证操作、Batch Stage Approve，以及 GitHub Hosted Runner 上的 OIDC 直接发布验收。它目前不是无人值守 Passkey 认证器，也不是覆盖全部 npm 命令的通用执行器。

### 已实现的功能

| 模块 | 已实现能力 | 实际边界 |
| --- | --- | --- |
| CLI 与本地配置 | 类型化命令注册、帮助、配置校验、本地初始化、状态和验证报告 | 本地实现及契约测试 |
| 环境检查 | 默认离线的 doctor；可选检测 Node.js、npm、KeePassXC CLI、浏览器和 Git | 本地进程探测，不读取凭据、不访问 Registry |
| 包发布预检 | 读取包元数据和 Git 信息，执行 npm pack dry-run，生成脱敏候选包证据 | 本地预检，不会假装已验证 Registry 可用性 |
| npm 认证 | 通过 PTY/ConPTY 执行真实 npm 命令，捕获 npm Web OTP 的 `authUrl`，打开系统浏览器，并由 npm 自己完成 `doneUrl` 轮询 | 已完成真实服务验收；Passkey 确认仍由人完成 |
| KeePassXC | 可注入适配器，以及通过真实 `keepassxc-cli` 读取本地 KDBX keyfile 数据库 | 已验证 keyfile-only 读取；没有程序化 Passkey 签名 API |
| Stage 发布 | 真实 Stage 只读操作，以及通过显式 npm Challenge 流程执行人工确认的 Stage 发布、批准和拒绝 | 已验证真实 npm 操作；写入必须经过人工 Passkey 认证 |
| Batch | Manifest 校验、规范化哈希、风险分类、SQLite 持久化调度器、取消、只读对账，以及人工门控的 Stage Approve | 一次真实 Batch Stage Approve 已完成摘要预检和 Registry 回读；不能据此宣称任意 npm 写操作都支持批量执行 |
| Trusted Publisher | Trust 工作流规划、只读 Trust 发现适配器，以及通过 npm Challenge 流程真实创建 Trust | 已验证 Trust 创建；CLI 的 apply/revoke 路径仍受限制 |
| GitHub OIDC | 生成最小权限的 Stage-only 或显式 direct-publish 工作流 YAML，并通过 9 项静态策略检查 | Stage OIDC 发布和 OIDC 直接发布均有真实 Hosted Runner 记录 |
| 分发 | npm 包元数据、构建/prepack、公开文件白名单和可执行 bin | 已公开发布 `npm-passkey-publisher@0.1.1` |

### 认证流程

真实 npm Challenge 流程如下：

```text
NPM_PASSKEY_REAL_CHALLENGE=1
        |
        v
npm 命令 -> PTY/ConPTY -> npm Web OTP authUrl
        |
        v
系统 Edge/Chrome -> 用户完成 Passkey 确认
        |
        v
npm 轮询自己的 doneUrl -> 命令完成
```

PowerShell 示例：

```powershell
$env:NPM_PASSKEY_REAL_CHALLENGE = "1"
$env:NPM_PASSKEY_CHALLENGE_BROWSER = "edge"
npm-passkey-publisher auth challenge -- stage approve <stage-id>
```

工具负责启动 npm 进程、观察真实认证挑战 URL、将挑战交给系统浏览器，并等待 npm 完成自己的认证流程。用户在配置的认证器中完成人工 Passkey 确认。工具不会导出 KeePassXC 私钥、伪造 WebAuthn Assertion、捕获认证 Token，也不会自动点击 Passkey 确认窗口。

### 发布与 OIDC

当前已经验证两条发布路径：

- **人工 Passkey 发布路径：** 工具通过 `auth challenge --` 执行真实 npm 命令。Stage 发布与批准、Trusted Publisher 创建和公开包发布均完成过真实 npm 操作及 Registry 回读。
- **GitHub OIDC 发布路径：** 包和 Trusted Publisher 关系完成配置后，GitHub Actions 可以使用 OIDC 发布，无需长期 `NPM_TOKEN`。Direct workflow 执行 `npm publish --provenance`，并使用最小权限 `contents: read` / `id-token: write`。

真实 OIDC 验收记录：

| 流程 | 证据 |
| --- | --- |
| Stage-only OIDC 发布 | [GitHub Hosted Run 46377122358](https://github.com/Swcmb/npm-passkey-publisher/actions/runs/46377122358) 成功完成；npm 暂存了 `npm-passkey-publisher-test@0.1.1`，没有使用 `NPM_TOKEN`，并发布了 Provenance。后续 Stage Approve 仍需要人工 Passkey 确认。 |
| Direct OIDC 发布 | [GitHub Hosted Run 46883877773](https://github.com/Swcmb/npm-passkey-publisher/actions/runs/46883877773) 无需 `NPM_TOKEN`，真实发布了 `npm-passkey-publisher@0.1.1`。Registry 回读验证了版本、`latest` 标签、integrity、shasum 和 Provenance attestation。 |

`workflow generate` 负责生成并检查工作流模板；它本身不会创建 npm 包、配置 npm Trusted Publisher、创建 GitHub 仓库或触发工作流。上面的 OIDC 真实发布记录来自单独完成配置并在 GitHub 上实际执行的流程。

### Batch 批量发布

Batch 子系统提供：

- Manifest 解析、校验、规范化哈希和风险分类。
- 与 Manifest 哈希、操作集合、候选包摘要及有效期绑定的授权能力。
- 基于 SQLite 的持久化调度器、排队操作取消，以及对未知结果的保守处理。
- 只执行目录中已支持命令形状的受限只读执行器。
- 仅针对 `npm stage approve <stage-id>` 的 Batch 人工门控能力。

2026-12-02，工具对 `@ianwusb/npm-passkey-smoke@0.0.2` 完成了一次真实 Batch Stage Approve。Passkey 确认之前，工具校验了 Stage ID、包名、版本、已批准的 SHA-256 候选包摘要，并将本地 tarball 的 SHA-1 与 Registry 返回的 Stage shasum 进行比对。随后从 Registry 回读的 integrity 和 shasum 与本地文件一致。

这证明了一个 Stage Approve 批量执行路径已经端到端工作，不能据此推导为任意 npm 写命令、Stage Reject 或所有多包组合都已支持。Stage Approve 的未知中断结果仍需要谨慎对账；调度器不会盲目重放不可重复写操作。

### 安全边界

- 真实 npm Challenge 执行需要显式启用。默认路由使用本地、记录型或拦截型边界，避免未授权的外部写入。
- Passkey 确认仍由系统认证器中的用户完成。
- npm 子进程使用参数数组、受限环境、执行超时和输出脱敏。
- 通用 npm 执行使用精确参数形状白名单，不是任意 Shell。
- 不支持和具有破坏性的命令形状会被拒绝。
- Batch 写入授权绑定到审核过的 Manifest 和候选包摘要；Stage Approve 还会将 Registry Stage 元数据与操作者本地 tarball 比对。
- 写入结果未知时不会盲目重试。
- Trust revoke 始终是单独控制的人工操作。

### 安装

当前记录的参考环境：

- Windows 11 x64
- Node.js `24.22.2`
- npm `11.19.1`

安装 npm 公共版本：

```bash
npm install --global npm-passkey-publisher@0.1.1
npm-passkey-publisher --help
```

从源码运行：

```bash
git clone https://github.com/Swcmb/npm-passkey-publisher.git
cd npm-passkey-publisher
npm ci
npm run cli -- --help
npm run cli -- doctor
npm run cli -- config validate
npm run cli -- auth list
npm run cli -- auth test
npm run cli -- scan .
```

全局安装后使用 `npm-passkey-publisher` 命令；源码目录中可以使用 `npm run cli -- <args>` 通过 tsx 运行 TypeScript 入口。

### 构建与测试

```bash
npm run build
npm run lint
npm run typecheck
npm run test:unit
npm run test:contract
npm run test:integration
npm run test:security
npm run test:webauthn:contract
npm run test:phase-gates
npm run test:e2e
npm run check:license
npm run check:public-hygiene
```

CI 会在托管 Linux、Windows 和 macOS Runner 上执行静态检查与契约测试。托管 CI 不会执行真实 npm 认证、真实 Passkey 确认或在线 Registry 写入。macOS Job 是补充性、非阻塞检查；macOS 真机 KeePassXC/Passkey 集成尚未验证。

### 当前限制

- **不支持无人值守 Passkey 确认。** 工具负责派发浏览器和观察 npm 挑战，但必须由用户完成 WebAuthn 确认。Windows UI Automation 路径已冻结，仓库中没有生产级驱动。
- **新 npm 包初始化尚未完全自动化。** 首次创建包和配置账户级 Trusted Publisher 仍需包所有者通过 npm 支持的授权流程完成。包与 Trust 关系建立后，已配置的 GitHub OIDC 工作流可以无人值守发布。`publish bootstrap` 当前只是本地发布计划，不会远程创建 npm 包。
- **KeePassXC 不提供程序化 Passkey 签名。** 本地 KDBX 读取路径仅验证了 keyfile-only；带密码 KDBX 解锁尚未实现。Passkey Provider 不提供 `sign()` API。
- **TOTP 不能替代 Passkey。** RFC 6238 Provider 和 PTY OTP 注入桥有契约/安全测试，但尚未验证真实 npm TOTP 集成。使用 Passkey 的 npm 账户收到的是 Web OTP/浏览器挑战，不是六位 TOTP。
- **通用 npm 命令目录有意保持精简。** 目录包含 23 个条目、24 种精确参数形状：3 种契约测试通过，20 个条目仍不支持。详见下方命令目录。
- **npm 11.19.1 的 Stage download 存在 BOM 问题。** Batch Stage Approve 预检使用 Registry Stage shasum 与操作者本地文件摘要比对，不依赖存在问题的下载响应。
- **Trust 管理遵循保守策略。** 已通过真实 npm Challenge 创建 Trust；通用自动 Trust 修改和自动撤销尚未开放，revoke 保留人工操作门槛。
- **跨平台证据尚不完整。** Linux 和 Windows 已纳入 CI；macOS 目前只有补充性静态 CI Job，没有 KeePassXC/Passkey 真实集成记录。
- **当前仍属于实验性发布工具。** 用于正式发布前，应先审阅安全边界，并使用可丢弃的测试包验证实际流程。

### 项目文档

- [架构说明](docs/architecture.md)
- [功能状态](docs/feature-status.md)
- [阶段门禁与真实服务证据](docs/phase-gates.md)
- [实现路线图](docs/roadmap.md)
- [Passkey 认证架构规格](project-context/specs/passkey-authentication-architecture-spec.md)

---

## Command reference / 命令参考

The status values below mirror the visible CLI help. “available” means the command is wired at its documented local, recording, or opt-in boundary; it does not automatically mean a real Registry write is available.

下表与 CLI 帮助中的可见命令状态保持一致。“available”表示命令在文档声明的本地、记录型或显式启用边界中已接线，不代表该命令默认可以真实写入 Registry。

### CLI commands

| Command | Status | Description / 说明 |
| --- | --- | --- |
| `setup` | available | Validate and save local configuration / 校验并保存本地配置 |
| `config validate` | available | Validate configuration without side effects / 无副作用地校验配置 |
| `doctor` | available | Inspect local environment; optional bounded probes / 检查本地环境，可选限时探测 |
| `status` | available | Show local configuration, credentials and run status / 查看本地配置、凭据状态和运行记录 |
| `status <runId>` | available | Inspect one persisted run / 查看指定运行记录 |
| `auth test` | available | Test local challenge classification and routing / 测试本地挑战分类与路由 |
| `auth list` | available | List authentication provider types / 列出认证 Provider 类型 |
| `auth passkey` | available | Run the fail-closed Passkey broker contract path / 运行默认失败关闭的 Passkey Broker 契约路径 |
| `auth challenge -- <npm args...>` | available | Opt-in real npm challenge with a human Passkey confirmation / 显式启用真实 npm Challenge，并由用户确认 Passkey |
| `exec -- <npm args>` | available | Run only exact supported shapes from the managed npm catalog / 仅执行 npm 命令目录中精确支持的参数形状 |
| `scan <dir>` | available | Local package preflight and sanitized inventory / 本地包预检与脱敏清单 |
| `batch plan <manifest>` | available | Validate and hash a batch manifest / 校验并计算 Batch Manifest 哈希 |
| `batch run` | available | Create and execute a gated durable batch run / 创建并执行受门控的持久化 Batch 任务 |
| `resume <id>` | available | Reconcile persisted operations; never blindly retry / 对账持久化操作，禁止盲目重试 |
| `cancel <id>` | available | Cancel queued operations without claiming remote rollback / 取消排队操作，不声称执行远程回滚 |
| `verify --batch <id>` | available | Verify local and observed postconditions / 验证本地状态与已观察到的后置条件 |
| `publish bootstrap` | available | Prepare a local first-publish plan; no remote package creation / 准备本地首次发布计划，不会远程创建包 |
| `publish direct` | available | Prepare a direct-publish plan; no write by default / 准备直接发布计划，默认不写入 |
| `publish stage` | available | Prepare a Stage-first plan; no write by default / 准备 Stage-first 计划，默认不写入 |
| `stage list` | available | List Stage records; real read requires explicit opt-in / 列出 Stage 记录，真实读取需要显式启用 |
| `stage inspect` | available | Inspect a Stage record / 查看 Stage 记录 |
| `stage download` | available | Read Stage tarball metadata; npm 11.19.1 has a known BOM issue / 读取 Stage tarball 元数据；npm 11.19.1 存在已知 BOM 问题 |
| `stage approve` | available | Recording/trapping by default; real approval uses the human-gated challenge or Batch path / 默认记录/拦截；真实批准需人工 Challenge 或 Batch 门控 |
| `stage reject` | available | Recording/trapping by default; real rejection uses the explicit challenge path / 默认记录/拦截；真实拒绝需显式 Challenge 流程 |
| `trust apply <package>` | available | Trust workflow planning; default route does not mutate npm Trust / Trust 流程计划；默认不修改 npm Trust |
| `trust list` | available | Read Trust inventory; real read is opt-in / 查看 Trust 清单；真实读取需要显式启用 |
| `trust verify <package>` | available | Render Trust verification findings / 输出 Trust 核验结果 |
| `trust revoke <package>` | available | Show revoke findings; does not perform automatic revoke / 展示撤销检查结果，不自动撤销 |
| `workflow generate` | available | Generate and statically validate an OIDC workflow / 生成并静态校验 OIDC 工作流 |
| `token` | planned | Token command family placeholder / Token 命令族占位 |
| `package` | planned | Package command family placeholder / Package 命令族占位 |
| `profile` | planned | Profile command family placeholder / Profile 命令族占位 |
| `token list` | unsupported | Unsupported exact command shape / 不支持该精确命令形状 |
| `token create` | unsupported | Unsupported exact command shape / 不支持该精确命令形状 |
| `token revoke` | unsupported | Unsupported exact command shape / 不支持该精确命令形状 |
| `package access` | unsupported | Unsupported exact command shape / 不支持该精确命令形状 |
| `package owner` | unsupported | Unsupported exact command shape / 不支持该精确命令形状 |
| `package deprecate` | unsupported | Unsupported exact command shape / 不支持该精确命令形状 |
| `package dist-tag` | unsupported | Unsupported exact command shape / 不支持该精确命令形状 |
| `package unpublish` | unsupported | Destructive shape; no operation / 破坏性操作形状，不执行 |
| `profile get` | unsupported | Unsupported exact command shape / 不支持该精确命令形状 |
| `profile set` | unsupported | Unsupported exact command shape / 不支持该精确命令形状 |
| `2fa enable` | unsupported | Unsupported exact command shape / 不支持该精确命令形状 |
| `owner ls` | unsupported | Unsupported exact command shape / 不支持该精确命令形状 |
| `team create` | unsupported | Unsupported exact command shape / 不支持该精确命令形状 |
| `org members ls` | unsupported | Unsupported exact command shape / 不支持该精确命令形状 |
| `view dist-tags` | unsupported | Not in the generic managed allowlist / 不在通用执行白名单中 |

### Managed npm execution catalog

The managed npm catalog is intentionally partial. Only the three read-only shapes below are marked supported for generic contract execution. A Batch-only human-gated Stage Approve capability does not change the global `npm-stage-approve` status in this catalog.

npm 命令目录刻意保持有限。只有以下三种只读命令形状支持通用契约执行。Batch 专用的人工门控 Stage Approve 不会改变目录中 `npm-stage-approve` 的全局 unsupported 状态。

| Exact npm shape | Generic exec status | Notes / 说明 |
| --- | --- | --- |
| `npm --version` | supported (contract-tested) | Read npm version / 读取 npm 版本 |
| `npm view <package> version` | supported (contract-tested) | Read one package version / 读取单个包的版本 |
| `npm whoami` | supported (contract-tested) | Identity shape is contract-supported; real account authentication is not implied / 身份查询通过契约测试，不代表真实账户认证已接通 |
| `npm profile set <field> <value>` | unsupported | No operation / 不执行 |
| `npm 2fa enable` | unsupported | No operation / 不执行 |
| `npm publish` | unsupported | Publishing uses the explicit Passkey or external OIDC path / 发布走显式 Passkey 或外部 OIDC 流程 |
| `npm unpublish <package>` | unsupported | Destructive; blocked / 破坏性操作，阻止执行 |
| `npm deprecate <package>@<version> <message>` | unsupported | No operation / 不执行 |
| `npm dist-tag add <package>@<version> <tag>` | unsupported | No operation / 不执行 |
| `npm access set public <package>` | unsupported | No operation / 不执行 |
| `npm stage list` | unsupported | Stage read uses its dedicated read-only adapter / Stage 读取使用独立只读适配器 |
| `npm stage view <stage-id>` | unsupported | Stage read uses its dedicated read-only adapter / Stage 读取使用独立只读适配器 |
| `npm stage approve <stage-id>` | unsupported | Batch-only human-gated route; not generic exec / 仅 Batch 人工门控路径，不开放给通用 exec |
| `npm stage reject <stage-id>` | unsupported | Destructive write; separately gated / 破坏性写操作，单独门控 |
| `npm stage download <stage-id>` | unsupported | Dedicated Stage adapter; known npm BOM behavior / 使用独立 Stage 适配器；存在已知 npm BOM 问题 |
| `npm trust github ...` | unsupported | Two exact shapes are catalogued; real Trust creation was performed through the manual challenge route / 目录收录两种精确形状；真实 Trust 创建走人工 Challenge 流程 |
| `npm trust list` | unsupported | Read-only Trust discovery uses its dedicated adapter / 只读 Trust 发现使用独立适配器 |
| `npm trust revoke <package> --id <trust-id>` | unsupported | Manual-only destructive operation / 仅允许人工执行的破坏性操作 |
| `npm token list` | unsupported | No operation / 不执行 |
| `npm owner ls <package>` | unsupported | No operation / 不执行 |
| `npm team create <team>` | unsupported | No operation / 不执行 |
| `npm org members ls <org>` | unsupported | No operation / 不执行 |
| `npm view <package> dist-tags` | unsupported | Not in the generic managed allowlist / 不在通用执行白名单中 |

### Environment variables / 环境变量

| Variable | Purpose / 用途 |
| --- | --- |
| `NPM_PASSKEY_REAL_CHALLENGE=1` | Explicitly enable the real npm challenge route / 显式启用真实 npm Challenge |
| `NPM_PASSKEY_CHALLENGE_BROWSER=edge` or `chrome` | Select the installed system browser / 选择已安装的系统浏览器 |
| `NPM_PASSKEY_CHALLENGE_TIMEOUT_MS` | Bound the challenge wait / 设置认证等待超时 |
| `NPM_PASSKEY_REAL_EXEC=1` | Run supported read-only npm catalog shapes as a real local process / 通过真实本地进程执行目录中受支持的只读命令 |
| `NPM_PASSKEY_REAL_STAGE=1` | Enable real read-only Stage inspection / 启用真实只读 Stage 查询 |
| `NPM_PASSKEY_REAL_TRUST=1` | Enable real read-only Trust listing / 启用真实只读 Trust 列表 |
| `NPM_PASSKEY_TRUST_PACKAGE` | Limit the Trust list query to one package / 将 Trust 查询限定到一个包 |
| `NPM_PASSKEY_BATCH_APPROVAL` | Supply the manifest-bound Batch approval document / 提供与 Manifest 绑定的 Batch 授权文件 |
| `NPM_PASSKEY_BATCH_EXEC=1` | Enable the bounded Batch executor / 启用受限 Batch 执行器 |
| `NPM_PASSKEY_BATCH_WRITE=1` | Enable the separately gated Batch write router / 启用单独门控的 Batch 写入路由 |
| `NPM_PASSKEY_WRITE_APPROVAL` | Supply exact argv approval; it must match the planned operation / 提供精确 argv 授权，且必须与计划操作一致 |
| `NPM_PASSKEY_STAGE_ARTIFACT` | Point to the local tarball used by Stage Approve byte-identity checks / 指定 Stage Approve 字节一致性校验使用的本地 tarball |
| `NPM_PASSKEY_BATCH_RECONCILE=1` | Enable read-only Registry reconciliation on resume / 在 resume 时启用只读 Registry 对账 |
| `NPM_PASSKEY_STATE_FILE` | Set the local SQLite scheduler database path / 设置本地 SQLite 调度器数据库路径 |
| `NPM_PASSKEY_DOCTOR_PROBE_MODE=local` | Enable bounded local environment probes / 启用限时本地环境探测 |
| `NPM_PASSKEY_WORKFLOW_WRITE=1` and `NPM_PASSKEY_WORKFLOW_PATH` | Explicitly enable writing a validated workflow to one safe path / 显式允许将校验通过的工作流写入一个安全路径 |

---

## License

GPL-3.0-or-later.
