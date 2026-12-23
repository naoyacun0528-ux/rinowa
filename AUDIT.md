# 監査の案内（最初に読む）

Rinowa は、エンドツーエンド暗号化のメッセンジャー。これは Android・Web・共通のサーバーのソース一式で、版は `SOURCE-PACKAGE.json` にある。
頼みたいのは、**セキュリティの穴**と、**メッセージの送受信を中心とした不具合**を見つけること。

このリポジトリの文書とコメントは、作った側の主張にすぎない。「直した」「確認した」と書いてあっても、コードで確かめてほしい。

## 全体の形

| 部分 | 場所 | 役割 |
| --- | --- | --- |
| Android | `android/app/src/main/java/net/rinowa/app/` | Kotlin / Compose。暗号は matrix-sdk-crypto |
| Web / PWA | `web/src/` | React / TypeScript。暗号は同じ SDK の wasm 版 |
| 認可 | `firestore.rules` | 会話・鍵・設定の読み書きは、ほぼここだけで守っている |
| サーバー | `server/*.php` | 通知、端末の確認、写真と動画の置き場、TURN、Drive の接続、管理 |
| 配布 | `tools/`、`web/deploy.ps1` | 版の配布と、秘密の混入の検査 |

利用者の端末は Firestore に直接つながる。間に自前のサーバーは無い。だから Rules の穴は、そのまま全員の穴になる。

## 信頼の境界

- **Firebase と自前のサーバーは、本文を読めてはいけない。** 見えてよいのは、誰と誰がいつ話したか、大きさ、IP まで。
- **会話の相手は、信用しない。** 正規の利用者が、細工した文書・本文・画像・鍵・通話の合図を送ってくる前提で見る。
- **パスワードだけを知っている人**は、メールの認証コードを通らない限り、新しい端末を足せてはいけない。
- **確認済みの端末**だけが、端末の一覧・取り消し・退会を操作できる（端末ごとの合言葉）。
- 端末そのものや、ブラウザの同じオリジンが乗っ取られた場合は、守れないと割り切っている。

## 見てほしい順

1. **`firestore.rules`**: 会話に入っていない人が読める・書ける道。端末の鍵の載せ替え（`trustedKey`、`deviceKeysShape`）。ワンタイム鍵と受信箱を他人が荒らしたときの影響。
2. **鍵の受け渡し**: `web/src/crypto.ts`、`android/.../crypto/CryptoEngine.kt`、`CryptoTransport.kt`。鍵を渡しそこねたのに成功とみなす道、順番の入れ替わり、同時実行、途中で落ちたとき。`ensurePublished` は、消えた公開鍵を署名し直して出し直す新しい処理で、特に見てほしい。
3. **送信の待ち行列**: `web/src/sendQueue.ts`、`messageCommit.ts`、`outbox.ts`、`android/.../data/SendQueue.kt`、`OutboxFile.kt`、`notifications/OutboxWorker.kt`。失われる・二重に届く・順番が変わる・別のアカウントで送る、のどれかが起きる道。
4. **端末の確認と取り消し**: `server/device-verify.php`、`DeviceVerification.php`、`TrustedDevices.php`。コードの総当たり、最初の端末の自動確認、合言葉の扱い、競合。
5. **退会とサインアウト**: `web/src/accountRemoval.ts`、`Account.tsx`、`android/.../auth/`、`data/AccountDataErasure.kt`、`AccountEraser.kt`。残るデータ、途中で止まったとき、次に使う人に前の人のデータが見える道。
6. **写真と動画**: `server/media*.php`、`web/src/media*.ts`、`android/.../media/`。他人のファイルの取得・削除、容量制限の回避、範囲取得、細工した画像。
7. **通話**: `web/src/Calls.tsx`、`call*.ts`、`android/.../calls/`。合図の偽造、IP アドレスの漏れ、切ったあとに残る接続。
8. **Web の配信**: `web/src/sw.ts`、`appCache.ts`、`shellUpdate.ts`、`site/`、`server/api.htaccess`。XSS、CSP、古い版に戻される道。
9. **バックアップ**: `web/src/backup*.ts`、`drive.ts`、`android/.../backup/`、`server/drive-session.php`。

作った側の目が届いていない所: Android の `ui/direct/` と `ui/lab/`、`core/` の各モジュール、`ios/`（製品に未接続の試作）。

## わざとそうしている（不具合として報告しない）

- **本格的な利用者はいない。** 古い版との互換は保たない。暗号化より前の平文メッセージは、アプリでは読まない。
- 相手の公開鍵（`cryptoDevices`）は、ログインした人なら誰でも読める。読めないと暗号化できない。
- ワンタイム鍵は、ログインした人なら誰でも消せる。尽きたら `fallback` を使う（`web/tests/fallback-key.mjs`）。
- 自動で送り直すのは、書いてから10分以内だけ。それより古いものは「未送信」で残し、本人が押したときに送る。
- 相手が鍵を1つも出していないうちは、送らずに待つ。
- 通知に本文は載せない。受け取った端末が取りに行って開く。
- 鍵が届いていない行を隠す操作は、表示だけ。サーバーからは消さない。
- `firebase-config.json` と `google-services` の API キーは公開される値。守っているのは Rules と App Check。

いずれも、**その方針が別の穴を生んでいるなら**報告してほしい。

## 分かっていて残していること

- App Check は強制していない。
- パスワードだけを知っている人は、確認していない端末からでも、会話から抜ける・送ったものを取り消す・アカウントを消すことができる。ログインの証明に端末の区別が無いため（`docs/AUDIT_2026_12_23.md`）。
- cross-signing は使っていない。相手の端末が本物かは、指紋の読み合わせでしか確かめられない。Firebase が悪意を持てば、偽の端末を足せる。
- 着信は端末の時計で「60秒以内」を判断する。時計が1分以上ずれた端末では鳴らない。
- Drive の接続情報は暗号化して置いているが、鍵も同じサーバーにある。
- 写真や動画の送信は、アップロードが終わる前にアプリのプロセスが終わると失われる（文字は残る）。

詳しくは `docs/CLOUD_THREAT_MODEL.md`、`docs/AUDIT_2026_12_22.md`、`docs/AUDIT_2026_12_23.md`。

## 動かし方

```bash
cd web && npm ci && npx tsc --noEmit
firebase emulators:start --only auth,firestore --project echo-cfe37   # 別の端末で、リポジトリの一番上から
VITE_FIREBASE_EMULATOR=1 npm run dev -- --mode test --port 5173       # 別の端末で、web/ から
npm test                                                              # web/ から
cd android && ./gradlew testDebugUnitTest                             # Firebase の設定ファイルは入っていない
php server/tests/trusted_devices_test.php                             # server/tests/ は1本ずつ
```

試すのは手元のエミュレーターだけにしてほしい。**公開中の `rinowa.net` と Firebase には、攻撃や負荷の試験をしない。**

## 報告の形

1件ずつ、次をそろえてほしい。

1. **重さ**: 重大 / 高 / 中 / 低
2. **場所**: `ファイル:行`
3. **誰が、何をすると、何が起きるか**: 具体的な手順。攻撃なら、必要な権限（未ログイン・ログイン済みの他人・会話の相手・サーバー）
4. **根拠**: 該当するコードの引用。呼び出し元までたどって、途中で防がれていないことを確かめる
5. **確かさ**: 再現した / コードから確実 / 推測
6. **直し方**: 最小の変更

推測だけのもの、一般論（「入力を検証すべき」など）、上の「わざとそうしている」に当たるものは、分けて最後に。
見つからなかった所も、**どこを見て問題が無いと判断したか**を書いてほしい。見ていない所は、見ていないと書いてほしい。
