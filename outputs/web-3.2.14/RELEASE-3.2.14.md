# Rinowa Web 3.2.14

2026-10-12 / Android は 0.23.17 と同時 / **未デプロイ**。

Web のアプリ本体は変えていない。サーバーの通知窓口（`server/push.php`、新しい `server/PushRecipients.php`）の修正を載せるための版。

- 承認していない相手には、通知を送らない（招待を使った通知のなりすまし・迷惑通知を止める）。`acceptedBy` の無い古い会話は全員承認済み扱い。
- 規則の試験（`web/tests/security-rules.mjs`）を、実物の鍵の束の形に合わせ、同名項目を使う手口の拒否を追加した。

詳細は Android 0.23.17 のリリースノートと `docs/AUDIT_RULES_2026_10_11.md`。デプロイは `web/deploy.ps1 -IncludeBackend`（あなたの判断）。
