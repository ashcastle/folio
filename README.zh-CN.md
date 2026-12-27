# Folio

[English](README.md) · [한국어](README.ko.md) · **简体中文** · [日本語](README.ja.md)

<img align="right" src="src-tauri/icons/128x128.png" width="80" height="80" alt="Folio">

**在一个应用里编辑文档、电子表格、演示文稿和 PDF。**

写报告、调整图表、给 PDF 添加批注，都可以在本机完成。用 Markdown 写作时，还能并排查看源码和预览。

[快速开始](#快速开始) · [支持的格式](#支持的格式) · [桌面应用](#运行桌面应用) · [使用指南（英文）](docs/guide.en.md)

[![安装了可选 Studio 工具的 Folio 英文主界面](docs/assets/folio-en.png)](docs/assets/folio-en.png)

[观看图表编辑演示（11 秒）](docs/assets/chart-edit.gif) · [电子表格截图](docs/assets/spreadsheet.png) · [更新记录（韩文）](CHANGELOG.md)

## 快速开始

**源码测试版 0.1.0-beta.1** · 想先在浏览器里试用文档编辑器，只需安装自带 npm 的 [Node.js 24 LTS](https://nodejs.org/zh-cn/download)。请使用 24.15.0 或更新的 24.x 版本。

1. 在 GitHub 上选择 **Code → Download ZIP**，下载并解压源码。
2. 在包含 `package.json` 的文件夹中打开终端。
3. 运行以下命令。

```sh
npm start
```

首次运行时，程序会按锁定的版本下载依赖并构建编辑器。如果浏览器没有自动打开，请访问终端里 **Local** 后面显示的网址。选择 **Word document** 或 **Markdown** 即可新建文档。结束时先保存文件，再回到终端按 **Ctrl+C** 停止服务。

浏览器预览在本机运行，无需安装 Git、Rust 或 Python。系统打印、原生文件选择窗口、系统文件转换和 AI 服务登录等功能需要使用[桌面应用](#运行桌面应用)。当前测试版提供源码，尚未附带安装包。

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

## 运行桌面应用

在 Node.js 的基础上，安装 Git、Python 3.12 或更高版本、Rust 1.93.1 和[适用于当前系统的 Tauri 构建工具](https://v2.tauri.app/start/prerequisites/)。在同一文件夹中运行以下命令。

```sh
npm run desktop
```

该命令会下载锁定版本的 Rust 依赖，在新解压的源码目录中安装 npm 依赖，然后以开发模式启动 Tauri 应用。如需指定 Python 解释器路径，请设置 `OFFICER_PYTHON`。首次编译桌面应用比启动浏览器预览耗时更长。

[构建和测试命令（英文）](docs/guide.en.md#build-the-document-editors) · [各平台验证结果（英文）](docs/verification.en.md) · [Linux（英文）](docs/linux-verification.md) · [Android 构建（韩文）](docs/android.md)

## 可选的 Studio 工具与命令行

- **Studio** 提供 17 款创作工具，涵盖照片、视频、音频、CAD 和三维建模。可以[从源码构建引擎](engines/studio/README.md)，也可以[导入版本匹配的本地资源包](docs/guide.en.md#optional-studio-and-cli)。上方截图展示的是完整版。浏览器预览和 Android 版仅包含文档编辑器。
- **CLI 和 MCP** 支持在不开启应用窗口的情况下处理文件。在搭载 Apple 芯片的 Mac 上[构建完整安装包](docs/open-source-release.md#mac에서-전체-앱과-cli를-로컬로-빌드할-때)，安装时勾选 CLI，再运行 `folio doctor` 检查安装结果。建议先[仅授予专用文件夹的只读权限](docs/cli.md)。
- **AI 编辑**可按需启用。你可以先审阅修改建议，再决定是否应用。请求可能会将文档上下文、附件、对话记录和已保存的指令发送给[所选 AI 服务](docs/agent-harness.md)。

## 参与开发

[源码结构（英文）](docs/guide.en.md#where-the-code-lives) · [贡献指南](CONTRIBUTING.md) · [已知限制和后续计划（韩文）](docs/verification-status.md) · [报告安全问题](SECURITY.md)

Folio 采用 [AGPL-3.0-only](LICENSE) 许可证。第三方代码、字体和引擎保留[各自的许可证](THIRD_PARTY_NOTICES.md)。打包前请阅读[分发说明](docs/open-source-release.md)。
