# GPT 划词翻译

在 Chrome 里划词或直接输入文字，用本机 Codex 做中英互译。

- **输入翻译**　点工具栏图标，或按 ⌘⇧E / Ctrl+Shift+E。输入或粘贴原文，按 ⌘+Enter / Ctrl+Enter 提交。关闭弹窗后翻译继续，重新打开就能查看结果。
- **网页划词**　选中文字，点选区旁的「译」，或按 ⌘⇧Y / Ctrl+Shift+Y，在原文旁阅读译文。

**本地调用 Codex CLI，在线完成翻译。** 两种方式共用本机 Codex 的模型选择，每次请求都使用独立的临时会话。每个人使用自己电脑上的 ChatGPT 登录和 Codex 额度，无需把账号或 API Key 交给扩展。此项目由社区维护，与 OpenAI 和 Google 无隶属关系。

[交给 Codex 安装](#交给-codex-安装) · [手动安装](#手动安装) · [快捷键与设置](#快捷键与设置) · [输入翻译](#输入翻译) · [网页划词](#网页划词) · [隐私与权限](PRIVACY.md) · [更新记录](CHANGELOG.md)

## 交给 Codex 安装

下载 [GPT-Translate-1.4.0.zip](https://github.com/dyfromnil/gpt-selection-translator/releases/download/v1.4.0/GPT-Translate-1.4.0.zip) 并完整解压，或直接使用源码仓库。输入翻译需要 1.4.0 或更高版本。可在 [Releases](https://github.com/dyfromnil/gpt-selection-translator/releases/latest) 查看最新版本和校验清单。

用本机 Codex 打开含有本 README 的文件夹，粘贴这段话即可。

> 请按本项目的 AGENTS.md 和 README.md 为当前用户安装或升级 GPT 划词翻译。检查 Python、Codex CLI 和 ChatGPT 登录，运行适合我系统的安装与自检命令。用 Chrome 的正常扩展管理界面加载安装器打印的 extension 文件夹，已安装时点「重新加载」。确认扩展弹窗显示输入框和本机 Codex 模型列表。用试读页的第一句英文做一次真实划词翻译，确认出现简体中文。仅操作这个扩展，保留我的其他标签页和设置。缺少登录或浏览器需要我确认时告诉我具体步骤，不要读取或复制凭据。

这段话授权一次在线翻译测试，会使用少量 Codex 额度。只想安装时，可以删掉测试那一句。Codex 需要能访问这台电脑和 Chrome。若它没有浏览器控制权限，请自行完成下方第 2 步。

### 环境要求

- 桌面版 Google Chrome 114 或更高版本，允许加载未打包的扩展。
- Python 3.9 或更新版本，仅使用标准库。无需 pip 或 npm 安装本项目的依赖。
- 已用 ChatGPT 登录的 [Codex CLI](https://developers.openai.com/codex/cli/)。运行 `codex login status` 应显示 `Logged in using ChatGPT`。如未登录，请本人执行 `codex login` 并完成浏览器授权。使用默认 Codex 登录位置。
- CLI 的 [App Server](https://developers.openai.com/codex/app-server/) 需支持 `--forced-login-method chatgpt`、`model/list`、`isolatedDynamicTools` 和 `outputSchema`。本版开发使用 CLI `0.180.0-alpha.5.1`。如果无法加载模型或创建隔离会话，请检查 CLI 兼容性。
- 本版主要在 macOS 上开发。Linux 和 Windows 的 Chrome 仍待实机验证。Windows 需要原生 `codex.exe`，不支持仅装在 WSL 中的 CLI。

## 手动安装

**从旧版升级**　先另存需要保留的输入和译文。运行新版安装命令更新本机助手，再到 `chrome://extensions/` 找到「GPT 划词翻译」点「重新加载」。无需先卸载，可保留模型选择、划词开关和网站设置。升级或重新加载会清空输入翻译的临时内容。

**1. 在项目根目录执行对应命令。** 安装器检查本机依赖，复制扩展和助手到当前用户的应用数据目录，注册 Chrome 原生消息助手并运行自检。无需管理员权限。

| 系统 | 安装或更新 | 默认安装目录 |
| --- | --- | --- |
| macOS | `sh install.sh` 或双击 `安装或修复.command` | `~/Library/Application Support/GPT-Translate` |
| Linux | `sh install.sh` | `~/.local/share/GPT-Translate` |
| Windows PowerShell | `.\install.cmd` | `%LOCALAPPDATA%\GPT-Translate` |

若自动发现失败，在命令后加 `--codex "可执行文件的绝对路径"`。Windows 请指定名为 `codex.exe` 的文件。若系统要求额外授权，请先核实下载来源与代码。安装程序不会降低系统安全设置。

**2. 在 Chrome 加载扩展。** 在地址栏输入 `chrome://extensions/`，开启「开发者模式」，点击「加载未打包的扩展程序」，选择安装器输出的 **extension** 文件夹。macOS 可按 ⌘⇧G 粘贴路径。若已安装本扩展，找到「GPT 划词翻译」点「重新加载」即可。部分 Chrome 版本关闭开发者模式会停用本地扩展。

**3. 验收。** 从 Chrome 的扩展菜单打开「GPT 划词翻译」，检查输入框和模型列表。以下两项可按需测试，提交翻译会消耗 Codex 额度。

- **输入翻译**　输入框为空时，选择「自动」，键入「图书馆今天提前两小时闭馆。」并按 Enter 换行，确认没有自动提交。点「翻译」，在等待时关闭弹窗，稍后重新打开，确认能查看原文和英文译文。点「清空」后再打开，确认内容已移除。
- **网页划词**　在普通网页上选一句英文，点「译」，确认原文旁出现简体中文。也可以在项目根目录运行 `python3 -m http.server 39768 --bind 127.0.0.1 --directory tests/page`（Windows 将 `python3` 换为 `py -3`），在 Chrome 打开[本地试读页](http://127.0.0.1:39768/)。测试后按 Ctrl+C 停止服务。

## 使用

### 快捷键与设置

| 操作 | macOS | Windows / Linux |
| --- | --- | --- |
| 打开输入翻译弹窗 | ⌘⇧E | Ctrl+Shift+E |
| 在输入框中换行 | Enter | Enter |
| 提交输入翻译 | ⌘+Enter | Ctrl+Enter |
| 翻译网页选区 | ⌘⇧Y | Ctrl+Shift+Y |

点弹窗右上角的齿轮，能看到「启用划词翻译」「在此网站启用」以及两个快捷键。关闭网页划词后仍可使用输入翻译。若默认组合键被占用或显示「未分配」，请到 `chrome://extensions/shortcuts` 重新绑定。「打开翻译面板」对应 Chrome 的「激活扩展程序」命令（`_execute_action`）。

### 输入翻译

打开弹窗后，光标自动进入输入框。直接键入文字或按 ⌘V / Ctrl+V 粘贴。也可以点「粘贴」，此时 Chrome 可能请求读取剪贴板的可选权限。拒绝授权或读取失败时，仍能用键盘粘贴。

默认方向为「自动」。英文译成简体中文，简体和繁体中文译成英文。也可以先选「译成中文」或「译成英文」，纯中文和纯英文也适用。

**打开弹窗、输入、粘贴和切换方向都不会自动提交。** 确认原文后点「翻译」或按提交快捷键。关闭弹窗后，扩展仍在后台处理请求。重新打开可查看进度或结果。点「停止」可尝试取消请求，点「复制译文」可复制结果。改方向后需再次提交。

弹窗只暂存一份当前输入及对应结果，不提供历史列表。编辑原文会替换旧内容，点「清空」可移除当前内容。重启浏览器、停用扩展、重新加载或升级都会清空暂存。普通窗口和无痕窗口各自暂存，详见[隐私说明](PRIVACY.md#输入翻译的暂存)。

每次最多提交 6,000 个 UTF-16 代码单元，超过时请分段翻译。超过 65,536 个 UTF-16 代码单元的草稿无法暂存，请先在别处保存。纯数字、纯标点或两者的组合不支持翻译。

### 网页划词

| 操作 | 效果 |
| --- | --- |
| 双击单词或拖选中文、英文或中英混合文本 | 显示「译」，仅划词不会发送请求 |
| 点「译」或按 ⌘⇧Y / Ctrl+Shift+Y | 发送选中文字并显示译文 |
| 点「复制译文」或「重新翻译」 | 复制当前译文，或重新发起一次翻译请求 |
| 点「改译成英文」或「改译成中文」 | 仅在中英混合选区已有译文时提供，用原文再翻译一次 |
| 按 Esc 或点空白处 | 收起卡片，并尝试取消仍在等待的请求 |

网页划词仅在已获授权的 HTTP 和 HTTPS 正文页面工作，跳过页面输入框和可编辑区域。Chrome 内置页、Chrome 应用商店、内置 PDF 阅读器、图片文字和本地文件不支持网页划词。可以手动将文字粘贴到扩展弹窗中翻译。

网页划词与输入翻译的提交长度和语言限制相同，同时最多处理 3 个翻译请求。英文单词可附音标和用法，长段落尽量保留原有分段。

### 中英混合时怎么判断方向

使用自动方向时，Codex 在**同一次请求**中判断方向并翻译。它结合原文主句的语法、语义和上下文判断整段以哪种语言为主，尽量保留人名、产品名、代码和网址。难以判断时，优先译成简体中文。

| 选中的整句 | 默认译成 | 译文出现后可选 |
| --- | --- | --- |
| 请在周五前把 meeting notes 发给 Maya。 | 英文 | 改译成中文 |
| Please send the 会议纪要 to Maya by Friday. | 简体中文 | 改译成英文 |

网页划词浮窗会标出「译为英文」或「译为中文」。如果方向不合适，点改译按钮，扩展会按指定方向**重新发送选中的原文**，再消耗一次 Codex 额度。改译只对当前选区生效，重新划词时恢复自动判断。纯中文或纯英文选区不显示改译按钮。

### 选择模型

打开扩展弹窗，在「翻译模型」中选择具体型号。列表来自本机 Codex 的 `model/list`，沿用它提供的显示名称。点弹窗右上角的刷新按钮可重新获取列表。选择保存在当前 Chrome 用户配置中，网页划词和输入翻译共用，从下一次翻译起生效，无需重启。

首次使用优先选用 `gpt-6.1-terra`。如果列表中没有它，则使用 Codex 模型列表中的默认项。可用模型随账号和 CLI 版本变化。手动选定的模型不再可用时，扩展会提示重新选择。

### 常驻进程

首次加载模型或翻译时，Python 助手启动 `codex app-server`，通过标准输入输出通信。切换模型或连续划词时复用进程，上一条译文不会加入下一条请求的上下文。

助手不设固定的空闲退出时间。它每分钟在空闲时检查一次自己启动的 Codex 进程，若测得驻留内存超过 512 MiB，就回收该进程。若进程被回收或意外退出，下次请求会重新启动它。Chrome 断开原生消息连接时，助手会关闭该进程。

### 连接与排查

- **看不到划词按钮**　确认设置里已开启网页划词和当前网站，页面有可选中的中文或英文，网站访问权限已开启。刷新旧页后重试。
- **输入后无法翻译**　确认文字包含中文或英文，长度不超过 6,000 个 UTF-16 代码单元。超过限制时请分段提交。若升级后没有输入框，请在 Chrome 重新加载扩展。
- **升级后只能英译中**　如果划中文不显示「译」，或翻译后没有方向标签，请确认已运行新版安装程序，在 `chrome://extensions/` 重新加载扩展，再刷新原网页。
- **模型列表为空或选择失效**　确认本机 Codex 已登录，点弹窗右上角的刷新按钮。若原模型已不在列表里，请重新选择。升级后看不到模型菜单时，确认已运行新版安装程序并在 Chrome 重新加载扩展。
- **本机助手未连接**　在解压目录运行 `python3 -I -B tools/doctor.py`，Windows 使用 `py -3 -I -B -X utf8 tools/doctor.py`。自检核对文件、注册、登录状态和模型目录，不发送翻译。升级 Python 或移动 Codex 后可重新安装以更新路径。
- **本机已连接但未返回译文**　检查网络、Codex 使用额度和 CLI 兼容性。可以在自检命令后追加 `--translate "Good morning."` 或 `--translate "早上好。"` 测一条真实请求，注意这会使用额度。还可同时传入 `--model` 和本机目录中的模型标识，指定该次自检使用的模型。
- **找不到安装目录**　在安装命令后追加 `--path`。安装目录中由脚本生成的文件只适用于当前设备，不能复制到另一台电脑使用。

### 卸载

在 Chrome 扩展管理页移除「GPT 划词翻译」。然后在安装包或源码根目录运行 `sh install.sh --remove`，Windows 使用 `.\install.cmd --remove`。脚本注销本机助手并移除内容仍与安装清单一致的文件，保留手动修改的文件和 Codex 登录。

## 数据与权限

扩展通过 [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) 与本机助手通信。助手只接受固定扩展 ID 的请求。每次翻译使用独立的只读临时会话，禁用工具、搜索和应用连接。你主动提交的文字会经 Codex 发给 OpenAI。扩展使用 `chrome.storage.session` 暂存当前输入和结果，没有自建中转服务器或翻译历史库。详见[隐私说明](PRIVACY.md)。

## 维护和发布

以下命令在**源码仓库**根目录运行。离线测试使用 Python 3.9+ 和 Node.js 22+，不需要真实账号。安装包只保留运行、安装与自检所需文件及说明。

```sh
python3 -B -m unittest discover -s tests
node --test tests/*.test.mjs
python3 -B tools/release.py
python3 -B tools/release.py --verify
```

版本号取自 `extension/manifest.json`。更新版本时一并更新此文档和 [CHANGELOG.md](CHANGELOG.md)。发布脚本按白名单构建，检查常见密钥、邮箱、私人路径和图标元数据，并统一 ZIP 时间戳及权限。在 `dist/` 生成安装包、带测试和构建工具的源码包及 `SHA256SUMS.txt`。发布时用 Git 跟踪源码，将三个产物作为 GitHub Release 附件单独提供。

可在发布文件所在目录运行 `shasum -a 256 -c SHA256SUMS.txt` 核验下载内容，Linux 可用 `sha256sum -c SHA256SUMS.txt`，Windows 可用 `Get-FileHash *.zip` 对照校验清单。校验值需来自可信渠道。

[MIT License](LICENSE) · 仅覆盖本项目代码及随附资源。使用 Chrome、Codex 及在线服务需遵守各自适用的条款。
