# Rinowa Web 3.3.0

2026-12-16 / Android 0.25.0 と同時 / https://rinowa.net/app/ に公開済み

## 変わったこと

- 公開先を `https://rinowa.net/app/` にしました。更新・復旧ページは `https://rinowa.net/update/` です。
- サーバーの窓口を `https://rinowa.net/api/` にまとめました。
- サーバーを CORE-X に移しました。`/api/` は PHP 8.4 で動かします。
- 認証メールはサーバー自身から `noreply@rinowa.net` で送ります。
- 端末間の履歴受け渡しのイベント名を `net.rinowa.history.v1` にしました（3.2.16 以前とは受け渡しできません）。
- 機能と画面は 3.2.16 と同じです。

## 確認した範囲

- `npm test`、Firestore Rules 151 件、更新機構のブラウザ試験 6 種
- PHP 23 試験（CORE-X の PHP 8.4.28）
- 本番: 各窓口の認証拒否、更新ページから worker 有効化まで、cron 2 本、メール送信
- ログイン後の実通信、実通知、実通話は未確認
