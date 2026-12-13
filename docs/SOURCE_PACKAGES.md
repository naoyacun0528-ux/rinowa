# ソース書庫の分離

2026-10-09から、ソースはAndroid・Web・iOS・全部入りの4種類を作成する。
以前のAndroid用とWeb用のZIPはどちらもリポジトリ全体だった。過去版は履歴として残し、今回の最新版から内容を分ける。

## 今回の成果物

| 書庫 | 主な内容 | 含めないプラットフォーム |
| --- | --- | --- |
| `rinowa-0.23.5-source.zip` | `android/`のアプリ・Gradleモジュール・CI、必要な仕様と共通試験データ、Firestoreルール | Web・iOS・PHPサーバー実装 |
| `rinowa-web-3.2.6-source.zip` | `web/`のReact/PWA、`server/`の共通PHPバックエンド、Firestoreルール・試験、必要な仕様と試験データ | Android・iOS実装 |
| `rinowa-ios-2026-10-11-android-0.23.5-web-3.2.6-source.zip` | `ios/App/`のSwiftUI試作、`ios/RinowaCore/`、CI、必要な仕様と共通試験データ | Android・Web・PHPサーバー実装 |
| `rinowa-all-2026-10-11-android-0.23.5-web-3.2.6-source.zip` | 3プラットフォーム・共通バックエンド・配布対象の資料・研究実装・ツール | 下記の配布除外物 |

AndroidとWebは同じバックエンドを利用する。バックエンドの実装・配備ツールはWeb用と全部入りに含める。
全体概要・現在地・ロードマップ・変更履歴・モジュール構成・原則・共通設計のmdは各専用ZIPにも同じ内容で入れる。
AndroidのZIPだけを読む場合も、まず`docs/RINOWA_OVERVIEW.md`からRinowa全体と他プラットフォームの状態を把握できる。
仕様や試験データの一部が複数ZIPにあるのは、単独でコードと互換性を確認するため。
各専用ZIPのREADMEにはビルド方法と範囲を記載し、`SOURCE-PACKAGE.json`には対象・版・状態を記録する。
複数プラットフォームを比較する資料からのリンク先は、全部入りにのみ含む場合がある。

iOSはネイティブ試作で、製品の認証・通信・通話・通知への接続は未完成。公開済みiOSアプリの版やIPAは存在しないため、書庫名は日付とする。iPhone/iPadで利用するWeb/PWAのコードはWeb用に含まれる。

## 作成方法

元のGitリポジトリで実行する。WindowsではPowerShell 7を使用する。

```powershell
# Android: APKも作成する通常のリリース
./tools/release.ps1

# Android: ソースだけ再梱包
./tools/release.ps1 -SourceOnly

# Web: ソースのみ
./tools/release.ps1 -WebSourceOnly

# iOS / 全部入り: ソースのみ
./tools/release.ps1 -SourceScope iOS
./tools/release.ps1 -SourceScope All
```

Android/Webは各ビルド設定の版から、iOS/全部入りは作成日から名前を決める。
出力先は順に`outputs/<Android版>/`、`outputs/web-<Web版>/`、`outputs/ios-<日付>/`、`outputs/all-<日付>/`。
ZIPを展開しただけの環境はGitリポジトリではない。各クライアントのビルド手順は書庫内READMEを参照する。

## 梱包ルール

専用ZIPの範囲の正本は`tools/source-scopes.json`。各プラットフォームのディレクトリに、必要な共通ファイルだけを追加する。
新しい外部ファイルをビルドや試験から参照した場合、この定義にも追加する。

全ZIPに共通して、Gitの追跡対象と無視されていない未追跡ファイルから作る。
以下は全部入りにも含めない。

- 署名秘密鍵、パスワード、端末固有設定、Firebaseの端末設定ファイル、サーバーの秘密設定
- Git履歴、依存ライブラリの展開済みフォルダ、ビルド結果、ログ、過去の成果物
- 配布対象外の作業用指示・内部記録・利用者の添付資料

隠しファイルも明示的な対象に含める。`.github/`、`.gitignore`などを圧縮ツールの仕様で落とさない。
完成した4書庫について、他プラットフォームの混入、必須ファイル、元ソースとの内容一致、識別情報と秘密ファイルの混入を確認する。
公開用のFirebaseプロジェクト設定や実際の署名鍵が必要なビルド・運用は、配布先で設定する。

最新の追加修正・検証範囲: [AUDIT_CODE_FOLLOWUP](AUDIT_CODE_FOLLOWUP_2026_10_10.md)。

同日の以前の書庫を残す場合は `-ArtifactTag android-0.23.5-web-3.2.6` を指定する。これは成果物名だけを区別し、iOS製品版の番号を意味しない。
