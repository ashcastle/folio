# Folio

[English](README.md) · [한국어](README.ko.md) · [简体中文](README.zh-CN.md) · **日本語**

<img align="right" src="src-tauri/icons/128x128.png" width="80" height="80" alt="Folio">

**文書、表計算、スライド、PDF の編集をひとつのアプリで。**

報告書を書き、グラフを整え、PDF に注釈を入れる。こうした作業は手元の端末で完結します。Markdown では、原文とプレビューを並べて編集できます。

[すぐに試す](#すぐに試す) · [対応形式](#対応形式) · [デスクトップアプリ](#デスクトップアプリを起動する) · [使い方（英語）](docs/guide.en.md)

[![別途 Studio ツールを追加した Folio のスタート画面（英語）](docs/assets/folio-en.png)](docs/assets/folio-en.png)

[グラフ編集のデモ（11 秒）](docs/assets/chart-edit.gif) · [表計算の画面](docs/assets/spreadsheet.png) · [変更履歴（韓国語）](CHANGELOG.md)

## すぐに試す

**ソースコード版 0.1.0-beta.1** · ブラウザーで文書エディターを試すには、npm 付属の [Node.js 24 LTS](https://nodejs.org/ja/download) をインストールします。24.15.0 以降の 24.x をお使いください。

1. GitHub で **Code → Download ZIP** を選び、ダウンロードしたファイルを展開します。
2. 展開先の `package.json` があるフォルダーでターミナルを開きます。
3. 次のコマンドを実行します。

```sh
npm start
```

初回は指定されたバージョンの依存パッケージを取得し、エディターをビルドします。ブラウザーが自動で開かない場合は、ターミナルの **Local** に表示された URL を開いてください。**Word document** または **Markdown** を選ぶと書き始められます。終了するときは、作業を保存してからターミナルで **Ctrl+C** を押してください。

プレビューは手元のパソコンで動作し、Git、Rust、Python のインストールは不要です。OS の印刷機能やファイル選択画面、システムを使った形式変換、AI サービスへのログインには[デスクトップアプリ](#デスクトップアプリを起動する)をお使いください。現在のベータ版はソースコードで提供しており、インストーラーは付属しません。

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

## デスクトップアプリを起動する

Node.js に加えて Git、Python 3.12 以降、Rust 1.93.1、[各 OS 用の Tauri ビルドツール](https://v2.tauri.app/start/prerequisites/)を用意します。同じフォルダーで次のコマンドを実行してください。

```sh
npm run desktop
```

指定されたバージョンの Rust 依存パッケージを取得し、新しく展開したフォルダーでは npm パッケージもインストールしてから、Tauri の開発モードで起動します。Python のパスを指定する場合は `OFFICER_PYTHON` を設定してください。初回のビルドにはブラウザー版より時間がかかります。

[ビルドとテストの手順（英語）](docs/guide.en.md#build-the-document-editors) · [動作確認の範囲（英語）](docs/verification.en.md) · [Linux（英語）](docs/linux-verification.md) · [Android のビルド（韓国語）](docs/android.md)

## Studio とコマンドライン

- **Studio** を追加すると、写真、動画、音声、CAD、3D モデリングなど 17 種類のツールを使えます。[ソースからビルド](engines/studio/README.md)するか、[同じバージョンのローカルパックを読み込みます](docs/guide.en.md#optional-studio-and-cli)。冒頭の画像は全ツールを追加した状態です。ブラウザーでのプレビューと Android 版には文書エディターのみが含まれます。
- **CLI と MCP** を使うと、ウィンドウを開かずにファイルを処理できます。Apple シリコン搭載の Mac で[全ツールを含むパッケージ](docs/open-source-release.md#mac에서-전체-앱과-cli를-로컬로-빌드할-때)を作り、インストール時に CLI を選んでください。`folio doctor` で動作を確認し、まずは[専用フォルダーへの読み取りだけを許可](docs/cli.md)することをお勧めします。
- **AI 編集**は任意です。修正案を確認してから反映できます。文書の一部、添付ファイル、会話履歴、保存した指示が[選択した AI サービス](docs/agent-harness.md)に送信される場合があります。

## 開発に参加する

[ソース構成（英語）](docs/guide.en.md#where-the-code-lives) · [貢献ガイド](CONTRIBUTING.md) · [既知の制限と今後の予定（韓国語）](docs/verification-status.md) · [セキュリティ上の問題を報告](SECURITY.md)

Folio のライセンスは [AGPL-3.0-only](LICENSE) です。外部のコード、フォント、エンジンには[それぞれのライセンス](THIRD_PARTY_NOTICES.md)が適用されます。パッケージを作る前に[配布に関する注意事項](docs/open-source-release.md)をご確認ください。
