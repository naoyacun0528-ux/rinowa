# 文書照合の記録

2026-10-08。対象は作業開始時のMarkdown 77件。プロジェクト資料60件を照合し、Swift依存のキャッシュ資料17件は編集対象から除外した。

## 結果

- 既存プロジェクト資料34件を更新。26件は変更不要として保持。削除なし。
- コードと最新の検証を正本にして、現在の機能、未実装、過去の観測を区別した。
- [CURRENT_STATUS](CURRENT_STATUS.md)を全体の入口、[ROADMAP](ROADMAP.md)を次の順序、[STATE](STATE.md)を版別履歴とした。
- 旧ROADMAPを[履歴](archive/ROADMAP_BEFORE_2026_10_08.md)として保存。凍結Yosegi仕様は変更前後のSHA-256一致を確認。
- 現行通話の追加と制限は[CALL_SCREEN_SHARING](CALL_SCREEN_SHARING.md)へ記録。

## 主な矛盾の修正

| 古い説明 | 現行の整理 |
| --- | --- |
| E2EE・通話・動画が未実装 | Android/Webで実装済み。実環境総合試験の完了とは分ける |
| Directは設計だけ | LabのNearby/LAN Helloコードあり。通常チャット経路・本人確認・Asset転送は未実装 |
| iOSコードがない | 画面と共有コア試作あり。製品サービス未接続。PWAと区別 |
| 本文キャッシュ200件 | 表示用の最新60件、32トーク・32MB。古い履歴は追加取得 |
| PINで新規バックアップ | 新規パスワード方式と旧PIN書庫の復元互換を区別 |
| Yosegi辞書32KB、Cloud導入不可 | 32KBは初期案、凍結仕様は8KB。暗号化payload内の実験は可能。通常チャットへ未投入 |
| Prototype 0はネット禁止 | 終了した段階の条件。現行Android/WebはCloud通信済み |
| Web更新は60秒確認・使用中再読込 | 現行は更新通知の受信と次回起動時反映。手動更新も残す |

## 次に必要な確認

Android/Webの新端末鍵同期、実Drive保存→消去→復元、iPhone/iPad PWAの中断・通知、最新通話と画面共有を実機で確認。その後に公開条件の残り、Yosegiの暗号化payload内実験、Directの本人確認と経路設計を進める。詳細はROADMAP。

## 更新した既存資料

配布対象外のローカル作業指針1件も更新した。以下は配布する資料の一覧。

- [README.md](../README.md)
- [docs/ACCOUNT_ONBOARDING.md](ACCOUNT_ONBOARDING.md)
- [docs/ANDROID_HARDENING.md](ANDROID_HARDENING.md)
- [docs/CACHE_POLICY.md](CACHE_POLICY.md)
- [docs/CALLS_ARCHITECTURE.md](CALLS_ARCHITECTURE.md)
- [docs/CALL_LIFECYCLE_FIXES.md](CALL_LIFECYCLE_FIXES.md)
- [docs/DIRECT_ARCHITECTURE.md](DIRECT_ARCHITECTURE.md)
- [docs/DIRECT_THREAT_MODEL.md](DIRECT_THREAT_MODEL.md)
- [docs/FIREBASE_SETUP.md](FIREBASE_SETUP.md)
- [docs/HAPTIC_STRENGTH.md](HAPTIC_STRENGTH.md)
- [docs/IOS_PARITY.md](IOS_PARITY.md)
- [docs/MEDIA_ARCHITECTURE.md](MEDIA_ARCHITECTURE.md)
- [docs/MODULES.md](MODULES.md)
- [docs/NOTIFICATION_DELIVERY_FIXES.md](NOTIFICATION_DELIVERY_FIXES.md)
- [docs/READ_RECEIPT_DELIVERY.md](READ_RECEIPT_DELIVERY.md)
- [docs/RESEARCH_ADAPTIVE_TRANSPORT.md](RESEARCH_ADAPTIVE_TRANSPORT.md)
- [docs/RESEARCH_COMPRESSION_SECURITY.md](RESEARCH_COMPRESSION_SECURITY.md)
- [docs/RESEARCH_E2EE.md](RESEARCH_E2EE.md)
- [docs/RESEARCH_MESH.md](RESEARCH_MESH.md)
- [docs/RESEARCH_WIRE_FORMAT.md](RESEARCH_WIRE_FORMAT.md)
- [docs/RINOWA_SIGIL.md](RINOWA_SIGIL.md)
- [docs/ROADMAP.md](ROADMAP.md)
- [docs/SATELLITE.md](SATELLITE.md)
- [docs/STATE.md](STATE.md)
- [docs/STICKER_ARCHITECTURE.md](STICKER_ARCHITECTURE.md)
- [docs/SYNC_AND_BACKUP.md](SYNC_AND_BACKUP.md)
- [docs/UI_REFRESH_NOTES.md](UI_REFRESH_NOTES.md)
- [docs/WEB.md](WEB.md)
- [docs/WEB_HARDENING.md](WEB_HARDENING.md)
- [docs/YOSEGI_CLOUD_EXPERIMENT.md](YOSEGI_CLOUD_EXPERIMENT.md)
- [research/README.md](../research/README.md)
- [design/neon-glass-ui/INTEGRATION_NOTES.md](../design/neon-glass-ui/INTEGRATION_NOTES.md)
- [site/yosegi/README.md](../site/yosegi/README.md)
