# Rinowa Android 0.23.18 / Web 3.2.15

2026-10-12 / Android versionCode 143 / Web 3.2.15。**どちらも公開していない。** Rules・サーバーも未デプロイ（0.23.17 / 3.2.14 の修正も同じく未デプロイ）。

コードの整理（重複・品質）。**画面に出る振る舞いは変えていない。** 詳細と、直していないものの一覧は `docs/CODE_QUALITY_2026_10_12.md`。

## 変更点

- Android `ThreadCache`: 裏の書き込みの待ち行列を共通部品（`DeferredCacheWrites`）に置き換えた。手書きの版は、1回失敗すると以後の書き込みが止まる作りだった。
  会話ごとの記録を200件に収める処理（2か所の重複）も1つにまとめた。
- Android `WarmThreads`: 上限つきの LRU を `BoundedMemoryCache` で書き直した（上限・追い出しの順は同じ）。
- Android `CryptoEngine`: SDK に「届いたもの」を渡す呼び出し（4か所）と、本文を封じる呼び出し（2か所）を、それぞれ1つの関数にした。
- Web `Account.tsx`: 設定ページの題名の表（2か所の重複）を `navigation.ts` の1つにした。
- サーバー: サービスアカウントのトークン取得（2つの似た処理）を `serviceAccountToken()` に1つにした。
  「POST か」「Bearer トークン」「同じサイトからか」の確認（窓口ごとに6〜7回の手書き）を `RequestHeaders.php` にまとめた。
- `tools/find-duplicates.py`・`tools/find-unused.py` を追加（コピーされたコード・使われていない宣言を探す）。

## 試験
- Android JVM 試験すべて通過、Lint 成功。署名は 0.23.17 と同じ証明書。
- サーバー: 新しい `service_token_test.php`・`request_headers_test.php` を含め、触った窓口の試験が通過。環境の都合で動かない4件（Windows の権限・パス、外部の部品）は、整理の前から同じ。
- Web: 型検査が通過（画面の見た目は実機・ブラウザで未確認）。

## 未確認・注意
- 実機がつながっていないので、暗号・保存・画面は実機で動かしていない。次にスマホをつないだときに、起動・送信・会話の再表示を一度確かめる。
- サーバーのデプロイで、新しい `RequestHeaders.php` が一緒に上がる（`web/deploy.ps1 -IncludeBackend` は `server/*.php` を全部送る）。
