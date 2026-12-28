# GPT 划词翻译

在 Chrome 里选中英文，点选区旁的「译」，在原文旁阅读中文。单词可附音标和用法，句子按语境翻译，长段落尽量保留原有分段。

**本地调用 Codex CLI，在线完成翻译。** 每个人都使用自己电脑上的 ChatGPT 登录和 Codex 额度。无需把账号或 API Key 交给扩展。此项目由社区维护，与 OpenAI 和 Google 无隶属关系。

[交给 Codex 安装](#交给-codex-安装) · [手动安装](#手动安装) · [使用](#使用) · [隐私与权限](PRIVACY.md) · [更新记录](CHANGELOG.md)

## 交给 Codex 安装

从项目 Releases 下载 `GPT-Translate-1.1.0.zip` 并完整解压，或克隆源码仓库。用本机 Codex 打开含有本 README 的文件夹，粘贴这段话即可。

> 请按本项目的 AGENTS.md 和 README.md 为当前用户安装 GPT 划词翻译。检查 Python、Codex CLI 和 ChatGPT 登录，运行适合我系统的安装与自检命令。用 Chrome 的正常扩展管理界面加载或更新安装器打印的 extension 文件夹。用随包试读页的第一句英文做一次真实划词翻译，确认出现中文。仅操作这个扩展，保留我的其他标签页和设置。缺少登录或浏览器需要我确认时告诉我具体步骤，不要读取或复制凭据。

这段话授权一次在线翻译测试，会使用少量 Codex 额度。只想安装时，可以删掉测试那一句。Codex 需要能访问这台电脑和 Chrome。若它没有浏览器控制权限，请自行完成下方第 2 步。

### 环境要求

- 桌面版 Google Chrome 114 或更高版本，允许加载未打包的扩展。
- Python 3.9 或更新版本，仅使用标准库。无需 pip 或 npm 安装本项目的依赖。
- 可用的 [Codex CLI](https://developers.openai.com/codex/cli/)，支持 `codex exec --ephemeral --ignore-user-config` 等参数。运行 `codex login status` 应显示 `Logged in using ChatGPT`。如未登录，请本人执行 `codex login` 并完成浏览器授权。环境使用默认 Codex 登录位置。
- macOS 已在真实 Chrome 上验证。Linux 已在隔离容器中用模拟 CLI 验证安装、消息传输和卸载。Windows 仅有路径、命令生成和运行环境等逻辑的离线测试。两者都尚未在对应系统的 Chrome 上实测。Windows 需要原生 `codex.exe`，不支持仅装在 WSL 中的 CLI。

## 手动安装

**1. 在解压后的根目录执行对应命令。** 安装器检查本机依赖，复制扩展和助手到当前用户的应用数据目录，注册 Chrome 原生消息助手并运行自检。无需管理员权限。

| 系统 | 安装或更新 | 默认安装目录 |
| --- | --- | --- |
| macOS | `sh install.sh` 或双击 `安装或修复.command` | `~/Library/Application Support/GPT-Translate` |
| Linux | `sh install.sh` | `~/.local/share/GPT-Translate` |
| Windows PowerShell | `.\install.cmd` | `%LOCALAPPDATA%\GPT-Translate` |

若自动发现失败，在命令后加 `--codex "可执行文件的绝对路径"`。Windows 请指定名为 `codex.exe` 的文件。若系统要求额外授权，请先核实下载来源与代码。安装程序不会降低系统安全设置。

**2. 在 Chrome 加载扩展。** 在地址栏输入 `chrome://extensions/`，开启「开发者模式」，点击「加载未打包的扩展程序」，选择安装器输出的 **extension** 文件夹。macOS 可按 ⌘⇧G 粘贴路径。若已安装本扩展，找到「GPT 划词翻译」点「重新加载」即可。部分 Chrome 版本关闭开发者模式会停用本地扩展。

**3. 验收。** 打开 Chrome 拼图菜单中的「GPT 划词翻译」，检查「本机 Codex 已连接」。在[英文文档](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging?hl=en)中选中一句英文，点「译」。浮窗出现中文即安装成功。可以固定工具栏图标，便于调整设置。

## 使用

| 操作 | 效果 |
| --- | --- |
| 双击单词或拖选英文 | 显示「译」，仅划词不会发送请求 |
| 点「译」或按 ⌘⇧Y / Ctrl+Shift+Y | 发送选中文字并显示中文翻译 |
| 点「复制译文」或「重新翻译」 | 复制中文，或重新发起一次请求 |
| 按 Esc 或点空白处 | 收起卡片，并尝试取消仍在等待的请求 |
| 点击工具栏图标 | 查看连接、暂停翻译、关闭特定网站或更改快捷键 |

每次最多 6,000 个 UTF-16 代码单元。一次最多处理 3 个请求。扩展仅在已获授权的 HTTP 和 HTTPS 正文页面工作，跳过输入框和可编辑区域。Chrome 内置页、Chrome 应用商店、内置 PDF 阅读器、图片文字和本地文件不在支持范围内。

### 连接与排查

- **看不到按钮**　确认插件已启用，页面含可选中的英文，网站访问权限已开启。刷新旧页后重试。快捷键冲突可在 `chrome://extensions/shortcuts` 调整。
- **本机助手未连接**　在解压目录运行 `python3 -I -B tools/doctor.py`，Windows 使用 `py -3 -I -B -X utf8 tools/doctor.py`。自检核对文件、注册、登录状态和命令行选项，不发送翻译。升级 Python 或移动 Codex 后可重新安装以更新路径。
- **本机已连接但未返回译文**　检查网络、Codex 使用额度和 CLI 兼容性。可以在自检命令后追加 `--translate "Good morning."` 测一条真实请求，注意这会使用额度。
- **找不到安装目录**　在安装命令后追加 `--path`。安装目录中由脚本生成的文件只适用于当前设备，不能复制到另一台电脑使用。

### 卸载

在 Chrome 扩展管理页移除「GPT 划词翻译」。然后在安装包或源码根目录运行 `sh install.sh --remove`，Windows 使用 `.\install.cmd --remove`。脚本注销本机助手并移除内容仍与安装清单一致的文件，保留手动修改的文件和 Codex 登录。

## 数据与权限

扩展需要在获准网页上检测选区，通过 [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) 与本机助手通信。助手只接受固定扩展 ID 的请求。翻译在独立临时目录运行，关闭命令执行、搜索和应用连接。选中文字会经 Codex 提交给 OpenAI。项目没有自建中转服务器或翻译历史库。详见[隐私说明](PRIVACY.md)。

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
