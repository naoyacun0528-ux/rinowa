# Rinowa Android 0.24.1 / Web 3.2.16

2026-12-13 / Android versionCode 145 / Web 3.2.16。

## 主な変更
- **アプリ内更新（自動更新）の本番公開**（0.24.0 の機能を含む）: 設定 →「アプリの更新」から XServer 経由で署名検証付き APK を自動更新できます。
- **端末ごとの自動合言葉トークン**: 端末確認時にサーバーが自動発行する 256-bit の合言葉を端末内へ暗号化保存（Android Keystore/Tink・Web 非抽出 WebCrypto）し、端末一覧・取り消し・通知登録解除・退会削除を合言葉必須にしました。
- **通知登録・公開鍵削除のサーバー経由化と Firestore Rules 厳格化**: 未確認端末からの端末鍵削除・通知停止・端末一覧取得を Rules で遮断し、合言葉を持つ確認済み端末からのサーバー経由操作に統一しました。
- **フィードバックの匿名化**: 投稿者・投票 ID を投稿ごとの SHA-256 ハッシュへ移行し、生のアカウント ID 露出を廃止しました。
- **P0 セキュリティ修正**: Firestore Rules の `ed25519` 署名鍵固定と時刻・異種フィールド検査、Web 通知プレビューの送信者・信頼状態検証、Android 退会時のキャッシュ平文メディア完全削除、PHP 側の排他ロック強化を反映しました。

## 試験
- Firestore Rules: `rules-tests/run.js` 151 件・`web/tests/security-rules.mjs` 152 件通過
- PHP 8.5.13（XServer 実環境）: 全 23 試験通過
- Web: `npm run build`・Node 単体試験全 10 本通過
- Android: Gradle 単体試験（`SwallowedErrorTest` 含む）・Lint・R8 署名付き release APK ビルドおよび `apksigner` 検証通過
