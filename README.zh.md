<div align="center">

<img src="build/icon.png" width="96" alt="TokenMeter 图标">

# TokenMeter

**在 Windows 托盘或 macOS 菜单栏中，一览你的 AI 订阅额度。**

<p>
  <a href="https://github.com/HSoo-Kim/TokenMeter/releases/latest/download/TokenMeter-Setup.exe"><img src="https://img.shields.io/badge/Download-Windows%20x64-000000?style=for-the-badge" alt="下载 Windows x64 版 TokenMeter"></a>
  <a href="https://github.com/HSoo-Kim/TokenMeter/releases/latest/download/TokenMeter-mac-arm64.dmg"><img src="https://img.shields.io/badge/Download-macOS%20Apple%20silicon-000000?style=for-the-badge" alt="下载 Apple 芯片 Mac 版 TokenMeter"></a>
  <a href="https://github.com/HSoo-Kim/TokenMeter/releases/latest/download/TokenMeter-mac-x64.dmg"><img src="https://img.shields.io/badge/Download-macOS%20Intel-000000?style=for-the-badge" alt="下载 Intel Mac 版 TokenMeter"></a>
  <a href="https://github.com/HSoo-Kim/TokenMeter/releases/latest"><img src="https://img.shields.io/github/v/release/HSoo-Kim/TokenMeter?style=for-the-badge&label=Release&color=007ec6" alt="最新发布版本"></a>
  <a href="https://github.com/HSoo-Kim/TokenMeter/releases"><img src="https://img.shields.io/github/downloads/HSoo-Kim/TokenMeter/total?style=for-the-badge&label=Downloads&color=1E90FF" alt="GitHub Release 累计下载量"></a>
  <a href="https://github.com/HSoo-Kim/TokenMeter/stargazers"><img src="https://img.shields.io/github/stars/HSoo-Kim/TokenMeter?style=for-the-badge&label=Stars&logo=github&logoColor=white&color=000000" alt="GitHub Stars"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-3DA639?style=for-the-badge" alt="MIT 许可证"></a>
</p>

<p><a href="README.md">English</a> · <a href="README.ko.md">한국어</a> · <b>中文</b></p>

<img src="docs/screenshot.png" width="420" alt="TokenMeter 显示 Codex、Claude、Gemini 网页和 Antigravity 的示例额度">

<p><sub>画面中的账号和额度为示例。Downloads 徽章统计 GitHub Release 文件的累计下载量。</sub></p>

</div>

TokenMeter 是 Windows 托盘及 macOS 菜单栏应用，可在一处查看 Codex、Claude、Gemini 网页和 Antigravity
的剩余额度。显示哪些额度和重置时间取决于各服务返回的数据。

## 主要功能

| 功能 | 说明 |
|---|---|
| **一个面板，独立额度** | 同时显示 Codex、Claude、Gemini 网页和 Antigravity 账号，不合并各自的额度池；也支持已有 Code Assist 许可的 Gemini CLI。 |
| **剩余额度与重置** | 显示服务返回的 5 小时、每周及模型专属额度，以及剩余百分比和重置时间。 |
| **多个账号** | 可添加同一服务的多个账号，拖动卡片调整顺序。 |
| **随时查看** | 点击托盘或菜单栏图标，或按 `Ctrl+Alt+U`（macOS 为 `⌃⌥U`）打开面板。环形图标反映使用最多的额度；默认每 60 秒刷新。 |
| **按需设置** | 切换深色与浅色主题、中文／English／한국어，设置快捷键及开机自启动（macOS 为登录时打开）。 |
| **自行选择更新** | 收到新版本通知后，可从面板内的更新按钮或托盘／菜单栏图标菜单启动已验证的更新。 |

## 下载

| 平台 | 文件 |
|---|---|
| Windows 10 / 11（x64） | [TokenMeter-Setup.exe](https://github.com/HSoo-Kim/TokenMeter/releases/latest/download/TokenMeter-Setup.exe) |
| macOS 13 及以上 · Apple 芯片 | [TokenMeter-mac-arm64.dmg](https://github.com/HSoo-Kim/TokenMeter/releases/latest/download/TokenMeter-mac-arm64.dmg) |
| macOS 13 及以上 · Intel | [TokenMeter-mac-x64.dmg](https://github.com/HSoo-Kim/TokenMeter/releases/latest/download/TokenMeter-mac-x64.dmg) |

不确定是哪种 Mac？在苹果菜单 →**关于本机**中，显示 Apple 芯片即为 Apple 芯片，显示 Intel 处理器即为 Intel。
以上链接始终下载最新版本。所有版本和文件都在 [Releases](https://github.com/HSoo-Kim/TokenMeter/releases) 页面；安装后有新版本时应用会提示。

## 快速开始

### Windows

1. 在 Windows 10 或 11（x64）上，从[下载](#下载)获取 `TokenMeter-Setup.exe`。
2. 运行安装包。应用安装在当前用户下，无需管理员权限，并可选择安装目录。
3. 点击托盘图标或按 `Ctrl+Alt+U` 打开面板，通过 `+` 添加账号。登录 Codex 或 Claude 需安装对应的 [`codex`](https://developers.openai.com/codex/cli) 或 [`claude`](https://docs.claude.com/en/docs/claude-code/overview) CLI。

安装包未做代码签名，SmartScreen 可能提示“Windows 已保护你的电脑”；选择
**更多信息 → 仍要运行**即可。卸载可在 Windows 设置 → 应用中进行，`%APPDATA%\TokenMeter` 里的配置会保留。

### macOS

1. 从[下载](#下载)获取与你的 Mac 对应的磁盘映像；需要 macOS 13 或更高版本。
2. 打开磁盘映像，把 TokenMeter 拖到“应用程序”文件夹。
3. 点击菜单栏中的环形图标或按 `⌃⌥U`（Control+Option+U）打开面板；右键点击图标显示菜单。TokenMeter 没有程序坞图标。
4. 通过 `+` 添加账号。登录 Codex 或 Claude 需要与 Windows 相同的 `codex` 或 `claude` CLI，登录在“终端”中进行。

应用仅做了 ad-hoc 签名、未经公证，因此首次启动会被拦截：请在系统设置 → 隐私与安全性中选择**仍要打开**。
在带刘海的屏幕上，菜单栏图标过多时环形图标可能被遮挡，此时仍可用快捷键打开面板。
卸载时把应用移到废纸篓即可，`~/Library/Application Support/TokenMeter` 里的配置会保留。

### 更新

从 1.3.0 起，TokenMeter 在启动时及每 6 小时检查 GitHub Releases 的稳定版本。
发现新版本时，会显示系统通知、面板顶部无需滚动即可看到的紧凑 **更新到 v...** 按钮，以及托盘右键菜单中的 **更新到 v...**。
点击任意一处都会下载安装包，根据 GitHub 发布元数据验证 SHA-256 和大小，然后在原目录安装并重新启动。
账号设置和登录状态会保留。当前已是最新版本时不显示按钮，自动检查不会自动下载或安装更新。
托盘菜单也提供 **检查更新** 和 **自动检查更新** 开关。
源码运行或没有可验证安装包时，将打开官方发布页面。

1.2.1 及更早版本没有更新功能，需先手动安装一次 1.3.0 或更新版本，之后才能收到通知。

在 macOS（1.4.0 及以上）上通过通知中心提示，同样可从面板内的更新按钮或菜单栏图标的右键菜单启动已验证更新。更新会下载与本机 CPU 对应的
`TokenMeter-<版本>-mac-<arch>.zip`，以同样方式验证后替换已安装位置的应用并重新打开。应用所在文件夹必须可由当前用户写入，
否则更新失败，正在运行的版本保持不变。

### 从源码运行

```
git clone https://github.com/HSoo-Kim/TokenMeter.git
cd TokenMeter
npm install
npm start        # 运行
npm run dist     # 生成 dist/TokenMeter-Setup-<版本>.exe
npm run dist:mac # 在 macOS 上生成 dist/TokenMeter-<版本>-mac-<arch>.dmg 和 .zip
```

这种方式需要 [Node.js](https://nodejs.org) 20+。在 Windows 上，`TokenMeter.cmd` 与 `npm start` 效果相同。

## 额度是怎么读到的

Codex 和 Claude 使用其 CLI 已保存在本机的 OAuth 凭据，并在原文件中刷新过期令牌。
Gemini 网页使用 TokenMeter 独立浏览器会话登录 Google。Antigravity 仅在打开面板或手动刷新时通过官方
Antigravity CLI（`agy usage --json`）读取 Gemini 额度，不读取或复制其登录凭据。

| 服务 | 凭据文件 | 用量接口 |
|---|---|---|
| Codex | `<home>/auth.json` | `chatgpt.com/backend-api/wham/usage` |
| Claude | `<home>/.credentials.json`（macOS：登录钥匙串） | `api.anthropic.com/api/oauth/usage` |
| Gemini 网页 | `<home>` 中的独立浏览器会话 | Gemini 网页用量 GraphQL |
| Antigravity | 官方 Antigravity CLI（`agy`）登录 | `agy usage --json`（打开面板 / 手动刷新） |
| Gemini CLI（已有 Code Assist 许可） | `<home>/oauth_creds.json` | `cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota` |

Claude 还会返回按模型区分的每周额度，接口返回时就会多出一行 `每周 Opus`。

macOS 上的 Claude Code 把登录信息保存在登录钥匙串而非 `.credentials.json`：`~/.claude` 对应项目
`Claude Code-credentials`，其他文件夹对应 `Claude Code-credentials-<8 位十六进制>`，与 CLI 根据 `CLAUDE_CONFIG_DIR`
生成的名称一致。TokenMeter 通过 `/usr/bin/security` 读取并刷新该项目，没有该项目时读取文件。

### Google 账号

点击 `+` 添加 **Gemini 网页**或连接 **Antigravity**。两者额度互相独立，不合并显示。
在打开的 Google 窗口登录后关闭窗口，即可刷新网页账号的 5 小时及每周额度。每个账号会话独立，
退出登录不会影响 Chrome。Antigravity 不在后台轮询，而是在打开面板或手动刷新时通过官方 `agy` CLI（`agy usage --json`）按需读取 Gemini 额度。请先安装并登录 `agy`；TokenMeter 不提供共享 CLI 账号的退出功能，且省略共享的第三方 Claude/GPT 池，以保持独立 Codex 和 Claude 卡片清晰。
未返回的百分比或重置时间不会被猜测为可用额度。
在 Windows 上会在 `PATH`、`%LOCALAPPDATA%\agy\bin` 和 `%ProgramFiles%\agy\bin` 中查找 `agy.exe`；在 macOS 上会在 `PATH`、`~/.local/bin`、`~/.local/agy/bin`、`~/.agy/bin`、`/opt/homebrew/bin` 和 `/usr/local/bin` 中查找 `agy`。

个人账号的 Gemini CLI Google 登录已于 2026 年 6 月 18 日停止。CLI 选项仅用于已有 Code Assist
许可账号，不表示 Google AI Pro/Ultra 网页订阅额度。需安装官方 `gemini` CLI，完成交互式登录及项目设置。
新账号使用独立 `GEMINI_CLI_HOME` 下的 `.gemini/oauth_creds.json`。也可在该目录的 `settings.json`
设置 `{"tokenmeter":{"project":"project-id"}}`。
刷新令牌所需的 OAuth 客户端从已安装的官方 CLI 读取，不随应用分发。
非标准安装可在 `tokenmeter.cliPath` 指定官方 Gemini CLI 包目录。
参见 [Google 个人账号支持终止说明](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals)。

## 账号

配置保存在 `%APPDATA%\TokenMeter\config.json`（macOS：`~/Library/Application Support/TokenMeter/config.json`）。
其中一条记录就是一个账号，`home` 是该账号的 CLI 凭据文件夹：

```json
{
  "hotkey": "Ctrl+Alt+U",
  "theme": "dark",
  "lang": "en",
  "pollSeconds": 60,
  "accounts": [
    { "id": "codex-1", "type": "codex", "home": "~/.codex" },
    { "id": "codex-2", "type": "codex", "home": "~/.codex-2" },
    { "id": "claude-1", "type": "claude", "home": "~/.claude" }
  ]
}
```

- 上下拖动卡片即可调整顺序，顺序会被保存；`⋯` 菜单里也有「上移 / 下移」
- 卡片上的 `⋯`：登录（打开官方网页 OAuth）、退出登录、打开凭据文件夹、从列表移除
- 标题栏的 `+`：添加账号，会新建 `~/.codex-2` 之类的文件夹并在其中登录
- 登录时会在控制台窗口（macOS 为“终端”）中带上 `CODEX_HOME` / `CLAUDE_CONFIG_DIR` 执行 `codex login` / `claude auth login`，
  各账号互相隔离，不影响你已有的 CLI 会话。macOS 上 `~/.claude` 账号不设置 `CLAUDE_CONFIG_DIR`，与普通 `claude` 共用钥匙串项目
- 退出登录会删除该凭据文件（macOS 上还包括 Claude 的钥匙串项目），共用同一文件夹的 CLI 也会一并退出

## 设置

主题、语言和快捷键都在应用内修改，并保存到 `config.json`。底部的快捷键按钮可录制新组合：
点击后按下按键（必须含 Ctrl / Alt / Shift 之一，macOS 为 ⌃ / ⌥ / ⇧ / ⌘），`Esc` 取消。若组合已被其他应用占用，则保留原设置。

托盘菜单（macOS 为菜单栏图标的右键菜单）里的「打开 config.json」可直接定位该文件；手工编辑前请先退出应用（同一菜单 → 退出），改完再启动。

## 开发

```
set TOKENMETER_DEMO=1 && set TOKENMETER_SHOT=%CD%\docs\screenshot.png && npm start
```

macOS：

```
TOKENMETER_DEMO=1 TOKENMETER_SHOT="$PWD/docs/screenshot.png" npm start
```

用示例账号渲染一帧、保存 PNG 后退出。去掉 `TOKENMETER_DEMO` 则截取真实数据。

`npm run test:providers` 测试 Google 提供者，`npm run test:ui` 验证两种窗口高度、深浅主题及真实 preload IPC。

### 发布

修改 `package.json` 的 `version` 并提交，然后推送对应的 `vX.Y.Z` 标签。GitHub Actions
（[release.yml](.github/workflows/release.yml)）会在 Windows 和 macOS 上构建、测试，实际安装并启动 Windows 安装包，
再把所有文件上传到该标签的发布；发布不存在时会创建草稿。同时上传供上方下载链接使用的无版本号副本
（`TokenMeter-Setup.exe`、`TokenMeter-mac-arm64.dmg`、`TokenMeter-mac-x64.dmg`）。
撰写说明后发布草稿即可；应用内更新只检查已发布的版本。

## 许可证

MIT
