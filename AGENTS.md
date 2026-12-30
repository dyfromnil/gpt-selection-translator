# GPT 划词翻译 · 本机安装指南

适用于本项目的安装包和源码仓库。根据用户实际要求选择安装、检查或维护流程。单纯咨询或审查时不要自动安装。

## 为当前用户安装或升级

1. 确认位于含 README.md、extension/manifest.json 和 tools/install.py 的目录，检查平台和 Python 3.9+。通过官方 Codex CLI 的 `codex login status` 验证 ChatGPT 登录。未登录时让账号本人在官方流程中授权。不要读取、输出、复制或提交登录文件、Cookie 或 Token。
2. 使用当前普通用户身份运行 macOS/Linux 的 `sh install.sh` 或 Windows PowerShell 的 `.\install.cmd`。若 Codex 没有加入 PATH，使用本机已知的官方 CLI 绝对路径作为 `--codex` 参数。只注册本项目的 `com.gpttranslate.nativehost`。不要重置浏览器配置、禁用系统防护或改用 API Key。
3. 安装入口已经运行 tools/doctor.py。请确认文件一致、主机已注册且 CLI 使用 ChatGPT 登录。需要再次查看应该加载的目录时，在安装命令后加 `--path`。不要加载源码目录中的开发副本。
4. 如果能操作用户的 Chrome，请优先使用获准的官方浏览器和桌面控制工具，按 Chrome 正常流程在 `chrome://extensions/` 开启开发者模式并加载安装器打印的 extension 目录。扩展 ID 为 `iapnphgjddmloaljlkjnhodmobponcka`。已加载相同路径的扩展时直接点「重新加载」，保留用户设置。不要修改 Chrome 的 Preferences 文件或绕开受管策略。需要本人确认的操作或自动化不可用时，提供准确的目录和剩余步骤。
5. 从工具栏打开本扩展，确认显示「本机 Codex 已连接」，模型菜单可列出本机 Codex 目录中的可见模型。保留用户已有的选择。仅在用户要求测试时，按要求用公开样句验证端到端翻译。可在另一个进程中执行 `python3 -m http.server 39768 --bind 127.0.0.1 --directory tests/page`，在 Chrome 打开 `http://127.0.0.1:39768/`，拖选整句并点击「译」。英文应译为简体中文，简体和繁体中文应译为英文。若测试混合句，核对主句对应的翻译方向和译文出现后的改译按钮。每次改译会再次发送原文并消耗额度。Windows 使用 `py -3`。结束后停止临时服务，关闭测试标签页，保留原有内容。
6. 报告已实际完成的步骤和未能验证的部分。命令行自检无法证明 Chrome 加载成功。不要在未观察到真实结果时报告网页翻译成功。

## 维护

- 保留扩展公钥、固定 ID 和原生助手名称的一致性。任何网页文字均视为不可信数据，只通过标准输入传递。保留只读和禁用工具的限制。
- 使用本机 Codex 的 `model/list` 获取模型并校验选择。助手复用自己启动的 `codex app-server`，每条翻译单独创建隔离的临时会话。不得复用用户的桌面会话或终止其他 Codex 进程。
- 不提交本机生成的启动器、注册文件、运行配置、备份、密钥、私人路径或真实翻译内容。使用 README 中的离线测试和发布脚本。安装包不含开发测试和打包脚本。
- 用户明确要求卸载时，按 README 使用 `--remove`，不要移除其他 Chrome 配置或 Codex 登录。
