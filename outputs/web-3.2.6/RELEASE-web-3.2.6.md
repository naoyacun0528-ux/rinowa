# Rinowa Web 3.2.6

2026-10-11。

## 変更点

- IndexedDBの接続・commit/abort・版更新・UID別キューを共通化。別タブの同時復元と複合ID衝突を防ぐ。
- Android互換のメディア暗号を分離し、大きなデータの多重コピーを削減。区間再生は維持。
- 通話の表示とICE取得を分離。試験出力先を版ごとに統一し、動画を合成fixtureへ置換。
- 共通PHPの新規利用者共有容量枠・日次制限、信頼プロキシIP境界、実期限付きTURNキャッシュ、最大8並列通知配送を追加。
- Rulesで設定・通知端末・プロフィール・通話signals等の型/長さ・許可項目を制約。revoked端末の鍵公開/履歴要求を拒否。

## 確認と残り

npm test、IDB競合、実SDK、合成メディア/WebRTC成功。Rules262検査、PHP16試験群、Tink/WebCrypto6サイズ境界成功。今回のSafari/PWA・実通知・Drive消去復元・実TURNは未検証。大Blob全体バッファやSDK保存庫移行等は残る。
更新は使用中に強制再読込せず、準備後の次回起動と設定からの手動更新を維持。

詳細: docs/AUDIT_CODE_FOLLOWUP_2026_10_10.md、docs/AUDIT_REMEDIATION_2026_10_09.md。
