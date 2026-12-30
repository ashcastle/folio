# Folio

[English](README.md) · [한국어](README.ko.md) · [简体中文](README.zh-CN.md) · **日本語**

<img align="right" src="src-tauri/icons/128x128.png" width="80" height="80" alt="Folio">

**文書、表計算、スライド、PDF の編集をひとつのアプリで。**

報告書を書き、グラフを整え、PDF に注釈を入れる。こうした作業は手元の端末で完結します。Markdown では、原文とプレビューを並べて編集できます。

## Folio をダウンロード

**[ベータ版 0.1.0-beta.1](https://github.com/ashcastle/folio/releases/tag/v0.1.0-beta.1)** には文書エディターと 17 種類の Studio ツールがすべて含まれています。ターミナルや開発ツールは不要です。

> 以下の beta.1 インストーラーは Tauri 版です。macOS、Windows、Linux で [GPUI 版](docs/native.md)を使うには、このソースフォルダーで `npm run desktop` を実行してください。3D 設計の専用ウインドウには Studio パックが必要です。

| OS | ダウンロード | インストール方法 |
| --- | --- | --- |
| macOS · Apple シリコンと Intel に対応 | [**Mac 用 DMG**](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-macOS-universal.dmg) | ディスクイメージを開き、**Folio** を **アプリケーション** フォルダーにドラッグします。 |
| Windows · x64 | [**Windows 用 EXE**](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Windows-x64.exe) | インストーラーをダブルクリックし、画面の案内に従います。[WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) の導入時にインターネット接続が必要な場合があります。 |
| Linux · Ubuntu 24.04 · DEB | [x64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-x64.deb) · [arm64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-arm64.deb) | アプリセンターなどでパッケージを開き、**インストール**を選びます。 |
| Linux · RPM | [x64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-x64.rpm) · [arm64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-arm64.rpm) | ディストリビューション付属のパッケージ管理アプリで開いてインストールします。 |

一般的な Intel・AMD 搭載 PC では **x64**、ARM 搭載の Linux 端末では **arm64** を選んでください。このベータ版には Windows の発行元署名がなく、[Apple の公証](https://support.apple.com/ja-jp/102445)も受けていないため、警告が表示されたり、インストールがブロックされたりする場合があります。[チェックサム](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/SHA256SUMS)

[![別途 Studio ツールを追加した Folio のスタート画面（英語）](docs/assets/folio-en.png)](docs/assets/folio-en.png)

[グラフ編集のデモ（11 秒）](docs/assets/chart-edit.gif) · [使い方（英語）](docs/guide.en.md) · [変更履歴（韓国語）](CHANGELOG.md)

## 対応形式

| 形式 | できること |
| --- | --- |
| DOCX | 文章、表、画像、ページレイアウトの編集、変更履歴の確認、対応するグラフのプレビュー。 |
| XLSX | 数式、フィルター、セル書式の設定。画像や対応するグラフの移動とサイズ変更。 |
| PPTX | テキストや図形の編集、スライドショー、発表者ノートの確認、リハーサル時間の保存。 |
| PDF | 対応範囲内での文字修正、ハイライト、手描きの注釈、画像や背景を透過した印影の挿入。 |
| Markdown | 閲覧、原文の編集、左右に並べたプレビューの切り替え。 |
| HWP, HWPX | [RHWP](vendor/rhwp/README.md) を使って韓国の文書形式を開き、編集して保存。 |
| TXT, HTML, HTM | DOCX のコピーとして読み込み。 |
| XLS, CSV, TSV, ODS | XLSX のコピーとして読み込み。 |
| DOC, RTF, ODT | macOS で LibreOffice または OS 標準の変換機能を使い、DOCX のコピーとして読み込み。 |
| PPT, ODP | macOS の `/Applications` にインストールした LibreOffice を使い、PPTX のコピーとして読み込み。 |

文書エディターで開けるファイルは 1 件につき **32 MiB** までです。原本を残し、変換後にフォント、改ページ、グラフ、埋め込みオブジェクトを確認してください。macOS 標準の変換機能では、表や画像が抜ける場合があります。マクロ、電子署名、暗号化ファイルへの対応には制限があります。

アプリの表示言語はスタート画面の右上で**英語と韓国語**から選べます。一部のテンプレートやダイアログは元の言語で表示されます。

## ソースから実行する

### すぐに試す

ブラウザーで文書エディターを試すには、npm 付属の [Node.js 24 LTS](https://nodejs.org/ja/download) をインストールします。24.15.0 以降の 24.x をお使いください。

1. GitHub で **Code → Download ZIP** を選び、ダウンロードしたファイルを展開します。
2. 展開先の `package.json` があるフォルダーでターミナルを開きます。
3. 次のコマンドを実行します。

```sh
npm start
```

初回は指定されたバージョンの依存パッケージを取得し、エディターをビルドします。ブラウザーが自動で開かない場合は、ターミナルの **Local** に表示された URL を開いてください。**Word document** または **Markdown** を選ぶと書き始められます。終了するときは、作業を保存してからターミナルで **Ctrl+C** を押してください。

プレビューは手元のパソコンで動作します。OS の印刷機能やファイル選択画面、システムを使った形式変換、AI サービスへのログインには[デスクトップアプリ](#folio-をダウンロード)をお使いください。

### デスクトップアプリを起動する

macOS、Windows、Linux 用の GPUI アプリをビルドするには、Git、Python 3.12 以降、Rust 1.100.0 と [OS ごとのビルドツール](docs/native.md) を用意し、同じフォルダーで以下を実行します。

```sh
npm run desktop
```

新規のフォルダーでは npm パッケージをインストールします。初回は Rust コードをビルドし、以降はソースやエンジンが変わるまで既存のアプリを起動します。Python のパスは `OFFICER_PYTHON` で指定できます。

[ビルドとテストの手順（英語）](docs/guide.en.md#build-the-document-editors) · [動作確認の範囲（英語）](docs/verification.en.md) · [Linux（英語）](docs/linux-verification.md) · [Android のビルド（韓国語）](docs/android.md)

## Studio とコマンドライン

- **Studio** は上記のインストーラーに含まれています。ソースから実行する場合は、[エンジンをビルド](engines/studio/README.md)するか、[同じバージョンのパックを読み込んでください](docs/guide.en.md#optional-studio-and-cli)。ブラウザーでのプレビューと Android 版は文書編集専用です。
- **CLI と MCP** はオプションです。Apple シリコン搭載の Mac で CLI やファイルの関連付けを設定する場合は、DMG の代わりに [Mac 用インストーラー PKG](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-macOS-arm64.pkg) を使います。インストール時に CLI を選び、まずは[専用フォルダーへの読み取りだけを許可](docs/cli.md)してください。
- **AI 編集**は任意です。修正案を確認してから反映できます。文書の一部、添付ファイル、会話履歴、保存した指示が[選択した AI サービス](docs/agent-harness.md)に送信される場合があります。

## 開発に参加する

[ソース構成（英語）](docs/guide.en.md#where-the-code-lives) · [貢献ガイド](CONTRIBUTING.md) · [既知の制限と今後の予定（韓国語）](docs/verification-status.md) · [セキュリティ上の問題を報告](SECURITY.md)

Folio のライセンスは [AGPL-3.0-only](LICENSE) です。外部のコード、フォント、エンジンには[それぞれのライセンス](THIRD_PARTY_NOTICES.md)が適用されます。パッケージを作る前に[配布に関する注意事項](docs/open-source-release.md)をご確認ください。
