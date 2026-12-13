# Rinowa Android 0.24.0 / Web 3.2.16

2026-10-12 / Android versionCode 144 / Web 3.2.16。**どちらも公開していない。サーバーも未デプロイ**（0.23.17〜0.23.18 の修正も同じく未デプロイ）。

## 新機能: アプリ内更新（自動更新）

Google Play の前に、APK を毎回入れ直さなくてよくする。**XServer だけ**で動く。画面は 設定 →「アプリの更新」。
仕組み・安全・運用・GitHub Releases を使わない理由は `docs/APP_UPDATE.md`。

- アプリが6時間おきに、XServer の `android-update.php` を見る。新しい版があれば、**Wi-Fi のとき**（設定で変更可）に取得し、
  **背面にいて通話中でないとき**に入れる。使っている最中は、お知らせだけ。
- 渡す前に、案内の形（決まったホスト）、大きさ、SHA-256、APK のパッケージ名・版・署名を確かめる。**同じ署名でない更新は、Android が断る**。
- 設定に「自動で更新する」「Wi-Fi のときだけ取得する」。既定は両方入。
- サーバー側: `android-update.php`、`AndroidRelease.php`。公開は `tools/publish.sh <版>`（APK を上げたあとで案内を置く）。
- Play で配るビルドは `-PinAppUpdate=false` で、機能と `REQUEST_INSTALL_PACKAGES` 権限が外れる。
- 構想の記録だけ（作っていない）: Rinowa Premium Program（`docs/PREMIUM_PROGRAM_IDEAS.md`）。

## その他
- `tools/release.ps1`: apksigner の警告で、成功しているのに止まる問題を直した（終了コードで判定）。
- Android 0.23.17 までの修正（セキュリティ・整理）を含む。

## 試験
- Android JVM 試験すべて通過（新しい `UpdateLogicTest` 7件）、Lint 成功。署名は 0.23.18 までと同じ証明書。
- サーバー: `android_release_test.php`・`android_update_http_test.php` 通過（合成の置き場所で、本物の窓口を動かした）。
- 案内の生成（`tools/android-release-manifest.mjs`）の出力が、サーバーの検査を通ることを確認。

## 未確認（実機がつながっていない）
- **更新の取得・確認・入れ込み・確認の画面・背面での静かな更新は、実機で動かしていない。** 特に、確認なしで入る条件（Android 12 以降で、このアプリが前回の入れ手になっているとき）は、端末で確かめる必要がある。
- 画面の見た目、「提供元不明のアプリ」の許可の案内の動き。

## 使い始めるには（あなたの操作）
1. この版の APK を、**手で1回**入れる（その1回だけ、許可が要る）。
2. サーバーに `android-update.php` と `AndroidRelease.php` を上げる（`web/deploy.ps1 -IncludeBackend`）。
3. 以後は、`tools/release.ps1` → `tools/publish.sh <版>` で、端末が自分で更新する。
