# コードの整理（重複・品質）2026-10-12

バグ修正を重ねたあとのコードを、重複と構造の面から調べて整理した記録。**振る舞いは変えていない**（試験で確かめた範囲）。
実機がつながっていなかったので、画面に出るもの・暗号の実機の動きは確かめていない。

## 調べ方

- `tools/find-duplicates.py`: 同じ行の並び（コピー）を探す。
- `tools/find-unused.py`: 宣言だけがあって、どこからも使われていない名前を探す。
- ファイルの大きさ、コメントの割合、似た役目のクラスの突き合わせ（手で読む）。

規模: Android 本体 約3.2万行（コード）、Web 約1.2万行、サーバー 約2千行、試験 約1.3万行。コメントの割合は Android 16%、Web 3%、サーバー 22%。
**文字どおりのコピーは少ない**（8行以上の一致は、ほぼ試験の中だけ）。「量が増えている」のは、コピーよりも、
役目が似た別の部品が並んでいることと、使われなくなった実験の残りのほうが大きい。

## 直したもの

| # | 場所 | 問題 | 直し方 |
| --- | --- | --- | --- |
| 1 | Android `ThreadCache` | 裏の書き込みの待ち行列を、`MessageCache` が使う共通部品（`DeferredCacheWrites`）と別に手書きしていた。**手書きの版は、1回書き込みが失敗すると、その後の書き込みが全部止まる**（例外でループが終わる）作りだった | 共通部品に置き換えた。失敗は記録して続ける |
| 2 | Android `ThreadCache` | 「会話ごとの記録を200件に収める（古いものから落とす）」処理が、既読位置と閲覧済みの2か所に同じ形で書かれていた | `dropOldConversations` に1つにまとめた |
| 3 | Android `WarmThreads` | 件数と大きさの上限つきの LRU を、`BoundedMemoryCache` とは別に再実装していた | `BoundedMemoryCache` で書き直した（上限・追い出しの順は同じ。試験5件通過） |
| 4 | Android `CryptoEngine` | SDK への「届いたものを渡す」呼び出しが4か所、同じ引数の並びで書かれていた。本文を封じる呼び出しも2か所 | `applySync` と `seal` にまとめた（-21行） |
| 5 | Web `Account.tsx` | 設定ページの題名の表が、見出しと一覧の2か所に同じ内容で書かれていた。題名を足すとき、片方を忘れうる | `navigation.ts` に `accountPageTitles`・`accountMenuPages` として1つにした（-45行） |
| 6 | サーバー | サービスアカウントのトークン取得が、範囲とキャッシュの場所だけ違う同じ処理として、`push_auth.php` と `account_service.php` に2つあった | `serviceAccountToken()` に1つにした。署名・キャッシュ・期限・失敗の試験を新設（`tests/service_token_test.php`） |
| 7 | サーバー | 「POST か」「Bearer トークン」「同じサイトからか」の確認が、窓口ごとに6〜7回ずつ手で書かれていた（書き方も少しずつ違った） | `RequestHeaders.php`（`requirePost`・`bearerToken`・`requireSameSite`）にまとめた。試験を新設 |

行数の差は小さい（約 -50 行、新しい部品と試験を除く）。減らすことより、**同じ判断が1か所にしか無い**状態にするのが目的。

## 見つけたが、直していないもの

### 直さないと判断したもの（理由）

- **権限確認の重複**（`IncomingCallNotifier`・`RinowaMessagingService` の通知の許可の確認）。静的解析（Lint）は関数をまたいだガードを追えないので、
  通知を出す場所そのものに確認が要る。コードのコメントに理由が書いてある。意図した重複。
- **画面（Compose）の5行ほどの重複**（余白・色・行の並び）。見た目に影響し、実機で見て確かめられないので触らない。
- **Android と Web で並んでいる実装**（暗号の受け渡し・履歴の同期・メディア）。言語が違い、共通化できない。仕様の食い違いを防ぐ試験で守っている。
- **試験の中の重複**（Web の `history-send.mjs` と `sync-latency.mjs` など）。共通の準備を `tests/` の補助に出す価値はあるが、
  試験が通ること自体が目的の場所なので、後回し。

### 大きい構造の課題（設計の判断が要る）

| 課題 | 状況 | 提案 |
| --- | --- | --- |
| 端末内の保存が3つの別々の仕組み（`MessageCache`＝一覧の最新1件、`ThreadCache`＝会話の本文、`MediaRepository`＝写真）で、暗号化・移行・退会の消去が各々にある | 動いている。一箇所に寄せると、暗号化した保存の移行を触るので危険 | 暗号化・消去の手順だけを共通の部品に出す。実機での試験が要る |
| 巨大なファイル: `CallController` 968行、`CryptoEngine` 915行、`ChatScreen` 878行、`MessageRepository` 856行、`CallOverlay` 825行、`MessageRow` 751行、`PhotoViewer` 749行、Web の `main.tsx` 1573行、`crypto.ts` 1051行、`Account.tsx` 933行 | すでに一部は分割済み | 1ファイルに2つ以上の役目が混ざる箇所から順に。画面に出るものなので実機で確かめながら |
| 実験用の画面が製品に入っている: `HapticLabScreen` 640行、`DirectLabScreen`・`DirectLabViewModel` 約1000行、`YosegiBenchmark` 174行 | 入口が設定の奥にあるかは未確認 | デバッグ用のソースセットへ移し、製品（release）に入れない |
| 使われていない実験の残り: `MessageWire.kt`（Yosegi のワイヤ形式、220行。通常のチャットには使わない）、`LinkClass.kt`（113行） | 他のファイルからはほとんど使われていない | 方針（Yosegi を続けるか）が決まってから |

### 使われていない宣言（消す前にあなたの確認が要る）

`tools/find-unused.py` の出力のうち、OS やライブラリが呼ぶ関数（`onXxx` など）を除いた候補。1回しか出てこない名前で、試験からも使われていない。

- Android: `AuthViewModel.checkVerification`、`BackupCipher.MIN_API`、`CallModels.durationSeconds`、`HistoryExchange.hasOtherDevices`、
  `LocalStickerStore.missReason / persistLocal / localIds`、`MediaRepository.sizeOf`、`StickerRepository.saveLibrary`、`UserRepository.updateDisplayName`、
  `DirectTransport.asText / PermissionMissing`、`MessageBody.accentOnBubble`、`Models.isSticker`、
  `MessageWire` の `toWire / fromWire / contextFor / decompress / directUsesYosegi / compressionEnabled`、
  `RinowaDb` の `PUBLIC_KEY / REVOKED_AT / MAX_THUMB_BYTES / BYTE_COUNT`、
  デザインの部品 `RinowaFrameRate.preferFrameRate / maxHz / minHz`、`RinowaMotion.followSpring / DURATION_SLOW / StartSlop / offsetOf`、`RinowaTheme.RinowaText`、`AnalyticsEvent.HapticsIntensity`。
- Web: `automaticBackup.ts` の `restoreDriveBackup`。

**消していない。** コミットされていない変更が多く、消すと戻せないため。「消してよい」と言ってくださればまとめて消す。

## 次にやるなら

1. 実機がつながったときに、端末内の保存の整理（上の表の1行目）。
2. 使われていない宣言の削除（承認後）。
3. 実験用の画面を release から外す。
