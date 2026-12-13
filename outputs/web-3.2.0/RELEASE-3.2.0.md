# Web 3.2.0

2026-10-10。監査修正用のローカル配布候補。本番未反映。

## 主な変更

- Androidとバックアップの正規ヘッダー40バイト・旧44バイト読取・保持世代を統一。
- 履歴鍵の提供前に既存端末の承認と端末鍵固定を追加。
- IndexedDBに端末IDを保持し、同一暗号保存庫をWeb Locksで排他。退会後の別タブからの書き戻しを防止。
- 通知用の鍵exportをキャッシュし、既存Service Worker登録を再利用。旧workerを生成物から除去。
- MIME由来拡張子を制限し、古いAbortSignal.any依存・更新画面のlight-dark依存を除去。
- 暗号SDK18.9.0へ更新。ローカル開発の本番誤接続ガード、Web/Rules CIを追加。
- PHPのプロバイダ制限、FCM登録削除条件、メール受信先quota、メディア認可、JSON応答、私有キャッシュの原子的保存を修正。
- Rulesの取り消し・文書schema・端末ID・通話の更新条件を強化。

## 検証

Web productionビルド、npm test、Firestore203検査、PHP構文31ファイル・7試験を通過。
ブラウザ合成試験で暗号化チャット・履歴承認・退会時消去・ページング・画像/720p動画・スタンプ・音声/映像切替・バックアップを確認。
iPhone/iPadの今回のPWA、実通知、実Driveの消去復元、Androidとの画面共有・TURN長時間通話は未確認。

## 未完・配布状態

SDK保存庫のpassphrase、cross-signing、旧版の承認強制、App Check enforce、IAM/公開キー利用制限、Drive refresh tokenの保存時暗号化などは残る。
Web/PHP/Rulesの本番更新・自動更新通知は行っていない。公開中のWebを3.2.0へ更新済みとは扱わない。
全167項目の対応・未了はソース同梱のdocs/AUDIT_REMEDIATION_2026_10_09.md、検証範囲はdocs/AUDIT_VALIDATION_2026_10_10.mdを参照。
