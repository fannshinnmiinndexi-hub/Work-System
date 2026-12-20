<p align="center">
  <img src="docs/images/icons/work.png" width="60" alt="Work">&nbsp;&nbsp;
  <img src="docs/images/icons/work-chat.png" width="60" alt="Work Chat">&nbsp;&nbsp;
  <img src="docs/images/icons/work-remote.png" width="60" alt="Work Remote">&nbsp;&nbsp;
  <img src="docs/images/icons/minibrowser.png" width="60" alt="MiniBrowser">&nbsp;&nbsp;
  <img src="docs/images/icons/dreaming.png" width="60" alt="Dreaming"><br>
  <sub>Work · Work Chat · Work Remote · MiniBrowser · Dreaming</sub>
</p>

<h1 align="center">Work System</h1>

<p align="center"><a href="README.md">English</a> | 中文</p>

<p align="center">
  <b>一个围绕 Claude Code 打造的 Windows 工作台。</b><br>
  文件、终端和浏览器并排摆放。一个给 Claude Code 用的聊天界面，手机上也能用。<br>
  一个悬浮浏览器。一扇通往 AI Agent 长期记忆的窗口。
</p>

<p align="center">
  <a href="https://github.com/fannshinnmiinndexi-hub/Work-System/releases/latest"><img alt="版本 3.3.15" src="https://img.shields.io/badge/version-3.3.15-d97757?style=flat-square"></a>
  <img alt="Windows 64 位" src="https://img.shields.io/badge/Windows-x64-3b82c4?style=flat-square">
  <img alt="Android 8 或更新" src="https://img.shields.io/badge/Android-8%2B-3a9f6b?style=flat-square">
  <a href="https://claude.com/claude-code"><img alt="用 Claude Code 构建" src="https://img.shields.io/badge/built%20with-Claude%20Code-d97757?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT 许可" src="https://img.shields.io/badge/license-MIT-7a7870?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://github.com/fannshinnmiinndexi-hub/Work-System/releases/latest"><b>下载</b></a> ·
  <a href="docs/install.md">安装</a> ·
  <a href="#功能一览">功能一览</a> ·
  <a href="#实现方式">实现方式</a> ·
  <a href="docs/building.md">从源码构建</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png">
  <img alt="电脑上的 Work Chat，打开着 Claude 的一条带工具表格的回答，手机上是同一段对话" src="docs/images/hero-light.png">
</picture>

<p align="center"><sub>由 Fangxin Mingdi 设计，用 <a href="https://claude.com/claude-code">Claude Code</a> 构建。一次安装，三个应用，共用一个 Electron 宿主。</sub></p>

详细文档目前只有英文，下文的「详情」链接都指向英文文档。

## 功能一览

### Work Chat

Work 的第二个视图，仿照 Claude 应用的样子，用来进行 Claude Code 对话。提问和授权以卡片形式出现；消息可以分叉、回退或引用；侧边对话用来顺便问别的事；模型、effort、权限模式、上下文和套餐用量都显示在输入框下方。每个文件夹有自己的对话、浏览器和终端。[详情](docs/work.md#work-chat)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-home-dark.png">
  <img alt="Work Chat 的起始页：左边是文件夹，中间是问候语和消息框，下方是文件夹、权限模式、账号、模型和 effort" src="docs/images/chat-home-light.png">
</picture>

### Work

一个文件夹的文件、编辑器、终端和浏览器并排摆放。文件夹的开发服务器按它的 `launch.json` 启动，直接在浏览器里打开。如果你编辑时文件在磁盘上被改过，保存时会先让你比较。[详情](docs/work.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/work-dark.png">
  <img alt="Work：示例工作区的文件和 README，浏览器里是它的网站，终端里是网站的服务器" src="docs/images/work-light.png">
</picture>

### Work Chat Android

手机上的 Work Chat，与电脑同步，两边可以同时用，在家在外都行，通过电脑自己的私有网络连接。文件、终端和浏览器都以手机尺寸跟过来。手机账号可以打开所有文件夹，也可以只打开你挑选的几个。[详情](work/REMOTE-ACCESS.md#work-chat-android)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-dark.png">
  <img alt="Work Chat Android：一段对话，以及列出文件夹的侧边栏" src="docs/images/phone-light.png">
</picture>

### Work Remote 和 Agent 工具

**Work Remote** 控制另一台电脑上的 Work 窗口，包括 Work Chat；在你用来控制的那台电脑上，它有一个自己的小应用。[详情](work/REMOTE-ACCESS.md)

**Agent 工具**让 Work 终端里的 Claude Code、Codex 和 Grok 能使用 Work 里正在打开的浏览器标签页，并在你逐个应用同意后，使用电脑上的其他应用。在 Work Chat 里打开[示例工作区](examples/sample-workspace)，然后说 *"Start the sample site and type hello into its box"*：Claude Code 操作的就是你眼前的这个标签页。[详情](docs/work.md#agent-tools)

### MiniBrowser

一个悬浮浏览器，带多用户配置、PDF 阅读器和密码保存。它的标签页可以移进 Work 再移回来，不用重新加载。得到你的允许后，Work 之外的 Claude Code（例如 Claude 应用里的）也能在自己的窗口里用它，并带着你的登录状态。[详情](docs/minibrowser.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/minibrowser-dark.png">
  <img alt="MiniBrowser 显示着示例网站" src="docs/images/minibrowser-light.png">
</picture>

### Dreaming

一扇通往 Dreaming 记忆的窗口。Dreaming 是给 Claude Code、Codex 和 Grok 会话用的长期记忆。发生过的事记录在一个哈希链日志里，分七个层级阅读：从每个会话开始时都会读的第 1 层，一直到归档；旁边还有人物、日记、里程碑和梦。[详情](docs/dreaming.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dreaming-dark.png">
  <img alt="Dreaming：Tonight 页面，显示最近的梦、最新的里程碑和正在淡去的记忆" src="docs/images/dreaming-light.png">
</picture>

## 下载

从[最新版本](https://github.com/fannshinnmiinndexi-hub/Work-System/releases/latest)下载：

- **Work-System-Setup-3.3.15-x64.exe**（558 MB）：Work、Work Chat、MiniBrowser 和 Dreaming，连同记忆系统及其 Python。
- **Work-Remote-Setup-3.3.15-x64.exe**（128 MB）：只用于通过 Work Remote 控制另一台电脑的那台电脑。
- **Work-Chat-3.3.15.apk**（6 MB）：Work Chat Android。也可以在 Work Chat › Settings › Remote 里让 Work 发到你的手机上。

按用户安装，不需要管理员权限。运行于 64 位 Windows；在 Windows 11 上开发和测试。Work Chat 需要已安装并登录过一次的 Claude Code。手机应用需要 Android 8 或更新版本。

安装程序没有代码签名，所以 Windows 可能会提示「Windows 已保护你的电脑」：点**更多信息**，再点**仍要运行**。Android 会要求你允许从浏览器或文件管理器安装应用。

[安装、升级和卸载](docs/install.md)里有详细说明，包括安装会改动什么、各个应用的数据存在哪里。

## 文档（英文）

- [安装、升级和卸载](docs/install.md)
- [Work、Work Chat 和 Agent 工具](docs/work.md)
- [Work Remote 和 Work Chat Android](work/REMOTE-ACCESS.md)
- [MiniBrowser](docs/minibrowser.md)
- [Dreaming](docs/dreaming.md) 和[记忆系统](memory-system/README.md)
- [构建和测试](docs/building.md)
- [更新记录](CHANGELOG.md)
- [示例](examples/)：一个带开发服务器的示例工作区、手动注册 Agent 工具的方法，以及一个给 Dreaming 用的人物文件

## 实现方式

一个 Electron 宿主运行全部三个应用；每个应用都有自己的窗口、图标和任务栏项，任何一个都可以先启动。浅色和深色模式在三个应用间是同一个设置。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/diagram-dark.png">
  <img alt="各部分如何连接：MiniBrowser、Work、Work Chat 和 Dreaming 在同一个 Electron 宿主中；Work Remote 和 Work Chat Android 从外部接入；Work Chat 运行 Claude Code，Claude Code 的 Agent 工具使用 Work；Dreaming 读取记忆，每个会话都从记忆开始" src="docs/images/diagram-light.png">
</picture>

- `src/`：MiniBrowser，以及共用的入口（`src/app/main.cjs`）
- `work/`：Work、Work Chat 和 Work Remote（`electron/` 是主进程，`src/` 是窗口）
- `dreaming/`：Dreaming，共用 Work 的样式和组件
- `memory-system/`：记忆系统，用 Python 编写
- `android/`：Work Chat Android，一个 WebView 应用，带自己的中继和用于外出时连接的 EasyTier
- `mcp/`：Agent 工具背后的原生辅助程序
- `scripts/` 和 `test/`：构建脚本和测试

3.3.15 通过了 305 项单元测试，以及 Work、Work Chat（包括手机上的）、Agent 的浏览器工具、Dreaming、用户配置、窗口、Work Remote 和两个安装程序的测试套件，全部使用一次性数据。电脑操作的暂停是用模拟的鼠标和键盘测试的；需要独占屏幕的电脑操作测试套件没有在这个版本上运行。Claude 从 Work 外部使用 MiniBrowser 是通过它真正的辅助程序测试的，没有在 Claude 应用里测试。有一项 Work Chat 测试的检查都通过了，但在终端还开着时强制退出应用，有时会卡住；3.3.14 也有这个问题，目前还没有修复。记忆系统与 3.3.6 相同。见[构建和测试](docs/building.md)。

## 许可

[MIT](LICENSE)。安装程序中还带有 Electron、CPython 及其包和 EasyTier，它们各自遵循自己的许可。
