# Folio

[English](README.md) · [한국어](README.ko.md) · **简体中文** · [日本語](README.ja.md)

<img align="right" src="src-tauri/icons/128x128.png" width="80" height="80" alt="Folio">

**在一个应用里编辑文档、电子表格、演示文稿和 PDF。**

写报告、调整图表、给 PDF 添加批注，都可以在本机完成。用 Markdown 写作时，还能并排查看源码和预览。

## 下载 Folio

**[测试版 0.1.0-beta.1](https://github.com/ashcastle/folio/releases/tag/v0.1.0-beta.1)** 已包含文档编辑器和全部 17 款 Studio 创作工具。无需打开终端或安装开发工具。

> 在 macOS、Windows 或 Linux 上运行[当前的 GPUI 桌面应用](docs/native.md)，请在源码目录执行 `npm run desktop`。文档、创意工具和 3D 设计都在同一窗口的标签页中打开。下方的 beta.1 安装包仍使用 Tauri。

| 系统 | 下载 | 安装方法 |
| --- | --- | --- |
| macOS · Apple 芯片和 Intel | [**Mac 版 DMG**](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-macOS-universal.dmg) | 打开磁盘映像，将 **Folio** 拖入**应用程序**文件夹。 |
| Windows · x64 | [**Windows 版 EXE**](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Windows-x64.exe) | 双击安装程序并按提示操作。安装 [WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) 时可能需要联网。 |
| Linux · Ubuntu 24.04 · DEB | [x64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-x64.deb) · [arm64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-arm64.deb) | 用应用中心或软件安装程序打开软件包，点击**安装**。 |
| Linux · RPM | [x64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-x64.rpm) · [arm64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-arm64.rpm) | 用发行版自带的图形软件包管理器打开并安装。 |

大多数 Intel 和 AMD 电脑请选择 **x64**，ARM 架构的 Linux 设备请选择 **arm64**。此测试版尚无 Windows 发布者签名，也未通过 [Apple 公证](https://support.apple.com/zh-cn/102445)。系统可能会显示警告或阻止安装。[校验和](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/SHA256SUMS)

[![安装了可选 Studio 工具的 Folio 英文主界面](docs/assets/folio-en.png)](docs/assets/folio-en.png)

[观看图表编辑演示（11 秒）](docs/assets/chart-edit.gif) · [使用指南（英文）](docs/guide.en.md) · [更新记录（韩文）](CHANGELOG.md)

## 支持的格式

| 格式 | 可执行的操作 |
| --- | --- |
| DOCX | 编辑文字、表格、图片和页面布局，审阅修订，预览部分类型的图表。 |
| XLSX | 使用公式、筛选和单元格格式，移动图片和支持的图表并调整大小。 |
| PPTX | 编辑文字和形状，放映幻灯片，查看演讲者备注并保存排练计时。 |
| PDF | 修改可编辑的文字，添加高亮、手绘标记、图片和透明背景的印章。 |
| Markdown | 在阅读、源码编辑和分栏预览之间切换。 |
| HWP, HWPX | 通过 [RHWP](vendor/rhwp/README.md) 打开、编辑和保存韩文办公文档。 |
| TXT, HTML, HTM | 导入为 DOCX 副本。 |
| XLS, CSV, TSV, ODS | 导入为 XLSX 副本。 |
| DOC, RTF, ODT | 在 macOS 上通过 LibreOffice 或系统转换器导入为 DOCX 副本。 |
| PPT, ODP | 在 macOS 上通过安装在 `/Applications` 中的 LibreOffice 导入为 PPTX 副本。 |

文档编辑器可打开的单个文件最大为 **32 MiB**。请保留原件，转换后核对字体、分页、图表和嵌入对象。macOS 系统转换器可能会遗漏表格和图片。对宏、数字签名和加密文件的支持有限。

目前应用界面支持**英文和韩文**，可在主界面右上角切换。部分模板和对话框仍使用原始语言。

## 从源码运行

### GPUI 桌面应用

请在 macOS、Windows 或 Linux 上安装 [Node.js 24 LTS](https://nodejs.org/zh-cn/download) 24.15.0 或更高版本、Git、Python 3.12 或更高版本、Rust 1.100.0 和[对应系统的构建工具](docs/native.md)。

1. 在 GitHub 上选择 **Code → Download ZIP**，下载并解压源码。
2. 在包含 `package.json` 的文件夹中打开终端。
3. 运行以下命令。

```sh
npm start
```

首次运行时会下载锁定版本的源码，并编译编辑器和 3D 计算程序。如果构建输入没有变化，后续会直接启动已构建的应用。可用 `OFFICER_PYTHON` 指定 Python 路径。 也可以用 `npm run desktop` 启动同一个应用。 如需仅构建 GPUI 应用而不启动，请运行 `npm run build`。

### 浏览器预览

想先在浏览器里试用文档编辑器，只需安装自带 npm 的 [Node.js 24 LTS](https://nodejs.org/zh-cn/download)。请使用 24.15.0 或更新的 24.x 版本。

```sh
npm run web
```

首次运行时，程序会按锁定的版本下载依赖并构建编辑器。如果浏览器没有自动打开，请访问终端里 **Local** 后面显示的网址。选择 **Word document** 或 **Markdown** 即可新建文档。结束时先保存文件，再回到终端按 **Ctrl+C** 停止服务。

[构建和测试命令（英文）](docs/guide.en.md#build-the-document-editors) · [各平台验证结果（英文）](docs/verification.en.md) · [Linux（英文）](docs/linux-verification.md) · [Android 构建（韩文）](docs/android.md)

## 可选的 Studio 工具与命令行

- **Studio** 已包含在 GPUI 桌面应用中。单独的[引擎资源包](engines/studio/README.md)和[导入命令](docs/guide.en.md#optional-studio-and-cli)用于构建网页和兼容版本。
- **CLI 和 MCP** 为可选功能。在搭载 Apple 芯片的 Mac 上，如需安装 CLI 或选择文件关联，请改用 [Mac 安装向导 PKG](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-macOS-arm64.pkg)。安装时勾选 CLI，建议先[仅授予专用文件夹的只读权限](docs/cli.md)。
- **AI 编辑**可按需启用。你可以先审阅修改建议，再决定是否应用。请求可能会将文档上下文、附件、对话记录和已保存的指令发送给[所选 AI 服务](docs/agent-harness.md)。

## 参与开发

[源码结构（英文）](docs/guide.en.md#where-the-code-lives) · [贡献指南](CONTRIBUTING.md) · [已知限制和后续计划（韩文）](docs/verification-status.md) · [报告安全问题](SECURITY.md)

Folio 采用 [AGPL-3.0-only](LICENSE) 许可证。第三方代码、字体和引擎保留[各自的许可证](THIRD_PARTY_NOTICES.md)。打包前请阅读[分发说明](docs/open-source-release.md)。
