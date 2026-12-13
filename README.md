# Rinowa

AndroidアプリとWeb/PWAで使うメッセンジャー。触覚と操作感を中心に設計する。

- パッケージ ID: `blog.nextlab.echo`
- 現在: クラウド通信・E2EE・通話を実装した検証版。Public Betaの公開条件は未達。
- 対象: Androidアプリ、Web/PWA（iPhone・iPad・PCを含む）。iOSネイティブは別途開発中。
- Web版は触覚を除いてAndroid版から移植中。公開先・確認状況は [docs/WEB.md](docs/WEB.md)
- 2026-10-11の現行版: Android 0.23.5 / Web 3.2.6。直近の端末メール認証・退会時Drive選択を保持し、監査の追加修正を統合。全167項目の対応と未了は [監査対応台帳](docs/AUDIT_REMEDIATION_2026_10_09.md)、検証・配布状態は [検証記録](docs/AUDIT_VALIDATION_2026_10_10.md)。

## 正本と優先順位

1. 個人情報の扱い: [PRIVACY_PRINCIPLES](docs/PRIVACY_PRINCIPLES.md)。例外を設けない。
2. 現在地・次の作業・資料一覧: [CURRENT_STATUS](docs/CURRENT_STATUS.md)。版ごとの変更・検証は [STATE](docs/STATE.md)。実装と動作確認を区別する。
3. 版・最小OS・ビルド設定: [app/build.gradle.kts](android/app/build.gradle.kts)。依存版は [libs.versions.toml](android/gradle/libs.versions.toml)。
4. 現在の脅威と限界: [CLOUD_THREAT_MODEL](docs/CLOUD_THREAT_MODEL.md)。Direct関連の脅威モデルは実験機能の範囲に限定する。
5. 今回の監査と公開条件: [ANDROID_HARDENING](docs/ANDROID_HARDENING.md)。

Prototype 0/1/2という過去の名称は開発経緯であり、現在の機能一覧ではない。

## ドキュメント

| ファイル | 内容 |
|---|---|
| [docs/RINOWA_OVERVIEW.md](docs/RINOWA_OVERVIEW.md) | **専用ZIP1つでも読める、全体構成・各版の状態・次の作業** |
| [docs/CURRENT_STATUS.md](docs/CURRENT_STATUS.md) | **現在地・未了・次の順序・資料の分類** |
| [docs/AUDIT_REMAINING_REASONS_2026_10_10.md](docs/AUDIT_REMAINING_REASONS_2026_10_10.md) | **監査の未了・一部が残った理由、対応可能範囲、完了までの作業** |
| [docs/STATE.md](docs/STATE.md) | 版ごとの変更・検証の記録 |
| [docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) | 何を作り、何を作らないか。判断の優先順位 |
| [docs/PRIVACY_PRINCIPLES.md](docs/PRIVACY_PRINCIPLES.md) | **メッセージ本文の扱い。絶対禁止事項** |
| [docs/HAPTIC_DESIGN.md](docs/HAPTIC_DESIGN.md) | Haptic Design System の仕様 |
| [docs/STICKER_ARCHITECTURE.md](docs/STICKER_ARCHITECTURE.md) | スタンプ。端末内処理・ID 参照・ローカル保持 |
| [docs/SYNC_AND_BACKUP.md](docs/SYNC_AND_BACKUP.md) | アカウント同期と復元。SYNC / BACKUP / CACHE の区別 |
| [docs/ANALYTICS_SCHEMA.md](docs/ANALYTICS_SCHEMA.md) | 収集するイベント・型・privacy risk |
| [docs/SIGNING.md](docs/SIGNING.md) | **署名鍵。失うと更新を届けられなくなる** |
| [docs/CALLS_ARCHITECTURE.md](docs/CALLS_ARCHITECTURE.md) | 音声・ビデオ通話。WebRTC / TURN / コーデック |
| [docs/MEDIA_ARCHITECTURE.md](docs/MEDIA_ARCHITECTURE.md) | 画像・動画。端末内加工・内容ハッシュ |
| [docs/SATELLITE.md](docs/SATELLITE.md) | **衛星通信（Starlink Direct）。細い回線で何をやめるか** |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 現行の未了と次の順序、Public Betaの公開条件 |
| [docs/YOSEGI_CLOUD_EXPERIMENT.md](docs/YOSEGI_CLOUD_EXPERIMENT.md) | 通常チャット形式の実SDK比較、相互復号、適用を見送る条件 |
| [docs/DIRECT_EXPERIMENT_2026_10_09.md](docs/DIRECT_EXPERIMENT_2026_10_09.md) | 2台での実測とDirect-2試作、残る認証・経路の課題 |
| [docs/SOURCE_PACKAGES.md](docs/SOURCE_PACKAGES.md) | Android・Web・iOS・全部入りソース書庫の内容と作成手順 |

## リポジトリ構成

```
.
├── docs/          仕様・思想（Android / iOS 共通）
├── android/       Android 実装（Kotlin + Jetpack Compose）
├── outputs/       ビルド成果物（バージョンごと）
├── tools/         リリース出力スクリプト
├── web/           Web/PWA 実装
├── server/        認証補助・通知・暗号化メディアの窓口
└── ios/           iOS ネイティブ実装（SwiftUI、未公開）
```

## 実機検証

操作感・触覚・挙動は実機で確認し、検証結果を仕様と実装に反映する。

**「実装した」は完了ではない。** UI・アニメーション・触覚は、実機確認 → フィードバック → 調整のループを経てはじめて完了とする。

2026-10-11の追加修正（Android 0.23.5 / Web 3.2.6）: [内容・検証範囲・残項目](docs/AUDIT_CODE_FOLLOWUP_2026_10_10.md)。
