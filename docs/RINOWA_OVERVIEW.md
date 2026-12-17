# Rinowaの全体像

<!-- docs-current: android=0.27.0 web=3.5.0 -->

2026-12-17時点。この文書と現在地・ロードマップ・変更履歴・モジュール構成はAndroid・Web・iOSの専用ソースZIPにも共通で含める。
1つのZIPから全体像を読めるようにし、実装コードは対象プラットフォームだけを含める。

現行コードはAndroid 0.27.0 / Web 3.5.0。Web と共通PHPは公開済みで、Android 0.27.0 は配布前（配布中は 0.26.0）。版ごとの変更は[STATE](STATE.md)、監査の項目ごとの判断は[対応台帳](AUDIT_REMEDIATION_2026_10_09.md)を読む。

## 製品と各版

Rinowaはアカウントで会話を同期するメッセンジャー。通常チャット・グループ・写真/動画・スタンプ・リプライ・送信取り消し・音声/ビデオ通話・通知・バックアップをAndroidとWebで実装している。操作感・アニメーション・触覚と、本文のプライバシーを設計の中心に置く。

| 対象 | 現在の状態 |
| --- | --- |
| Android | 0.27.0。Kotlin/Jetpack Compose、`net.rinowa.app`。Android 8.0/API 26以上、配布APKはarm64。触覚と端末の着信表示を含む。 |
| Web/PWA | 3.5.0。React/TypeScript。スマホ・タブレット・PCのブラウザ、ホーム画面から独立起動するPWAに対応。Androidと同じアカウント・バックエンド・暗号化方式を使う。触覚は移植対象外。 |
| iOSネイティブ | SwiftUIとSwift共通コアの試作。画面・形式・バックアップ部品などはあるが、製品の認証・実通信・暗号SDK・通話・通知・Driveへは未接続。公開アプリやIPAはない。 |

iPhone/iPadで現在利用するのはWeb/PWAであり、iOSネイティブ試作とは別。Webの機能にOSやブラウザの許可・制約が関わるため、Androidネイティブと着信・通知の挙動が完全に同じとは限らない。
Webの公開先は `https://rinowa.net/app/`。

## 全体の構成

```text
Android ─┐
Web/PWA ─┼─ Firebase Authentication: アカウントと認証
         ├─ Firestore: 会話・暗号化メッセージ・鍵配送・通話シグナリング
         └─ CORE-X/PHP: 暗号化メディア、Push配送、認証メール・Drive連携補助

端末内: Matrix SDKによるOlm/Megolm、復号済み表示キャッシュ、プロフィール/設定
通話:   WebRTC + 必要時TURN
退避:   Google Drive または暗号化バックアップファイル
実験:   Yosegiの本文形式、Nearby/LANによるRinowaDirect
```

| ソースの場所 | 役割 |
| --- | --- |
| `android/app/` | 認証・通信・暗号化・キャッシュ・通話・通知・Android画面 |
| `android/core/` | モデル・デザイン・触覚・形式などのGradleモジュール |
| `web/` | ブラウザ/PWA画面・通信・暗号SDK・通知Service Worker・更新処理 |
| `ios/App/` / `ios/RinowaCore/` | ネイティブ画面の試作 / Swiftの形式・モデル・バックアップ部品 |
| `server/` / Firestoreルール | 共通バックエンドと認可。Web用ZIPと全部入りに含む |
| `research/vectors/` / `research/wire/` | 共通の形式・暗号ID・触覚などの試験データ、形式の参照実装 |
| `docs/` / `tools/` | 原則・設計・検証記録 / 梱包・配備ツール |

## 保存と暗号化

アカウントの同期、バックアップ、キャッシュは役割が異なる。Firestoreにある暗号化履歴を読むには、その端末で対応する暗号鍵が必要。新端末で認証しただけで、古い履歴の復号まで常に完了するとは限らない。
Matrix SDKの標準暗号を使い、独自暗号は実装しない。端末内の最近の本文・既読・一覧・プロフィールをキャッシュし、先に表示して新着で更新する。写真/動画の大きなキャッシュは端末の空き容量などに応じて調整する。

バックアップは鍵と復元用の履歴を退避する経路であり、全メディア原本を永久保存するものではない。Google Driveの保存先設定を同じRinowaアカウントで共有しても、別ブラウザのGoogle認可まで自動的に取得できるわけではない。Drive以外には暗号化ファイルの書き出しがある。
退会では対象UIDの端末内キャッシュ・設定・復元履歴・暗号ストアを消す。通常のサインアウトと退会は区別する。

本文・暗号鍵・相手ID・会話IDをデバッグや分析のために収集しない。性能・形式の試験は合成データを使う。詳しい原則は[PRIVACY_PRINCIPLES](PRIVACY_PRINCIPLES.md)、現在の脅威と限界は[CLOUD_THREAT_MODEL](CLOUD_THREAT_MODEL.md)、同期と退避の区別は[SYNC_AND_BACKUP](SYNC_AND_BACKUP.md)を参照。

## Yosegi v1とRinowaDirect

Yosegi v1は凍結済みのメッセージ表現。通常チャット用の試作では、既存SDKのE2EEの内側で1通・圧縮なし・完全ID・Base64の形式を試した。合成5ケースのAndroid↔Web相互復号は成功したが、今回の形式では全ケースで短いJSONより暗号化後のサイズが増えた。通常送信への適用は無効のまま。凍結仕様は変更していない。

RinowaDirectはNearby/LANなどの近距離経路の実験。Pixel 10→We2の速度優先・省電力探索・LANで各15回の合成データACKを確認した。省電力設定はBluetooth限定や圏外動作の証明ではない。
Cloud送信を待たせずDirectを試すルータも試作しているが、既定拒否で製品には未接続。製品の身元確認・経路認証・メディア転送が必要で、通常チャットがすでにDirectで配信される状態ではない。

## 今回の変更と残る作業

0.23.4/3.2.5の記録: 監査A〜Gの初回追加修正。新規SDK保存庫の鍵保護、通信を待たせないSDKロック、既読再試行、UID別消去試験、APIの失効確認、Drive継続接続記録の暗号化、Web通話の中継限定選択、配備の完全性・rollbackを追加した。新端末の6桁メール認証と退会時のDrive選択を維持している。当時のJVM197件・Firestore Rules217件・PHP12試験と実SDKの合成ブラウザ試験を確認。今回の実機試験とは区別する。

以下の0.22.x/3.1.xは過去の変更・検証記録。

0.22.10/3.1.8でスタンプ表示中の戻る、Webの送信後の入力フォーカスと長押し、新着本文/時刻が遅れて確定する場合のアニメーションを修正。Chrome合成試験とAndroid単体121件/lintを確認。Pixel/We2の戻る、Safari/PWAの実キーボードと見え方は夜に確認する。[操作修正](CHAT_INTERACTION_FIXES.md)を参照。

0.22.9/3.1.6で通話履歴を通常の吹き出しへ統合し、連続した角形状と受信アイコンの余白を合わせた。通話直前のメッセージの時刻・既読を残す。
Androidのアプリ単体121件・lint・署名付きR8 release、公開APKの内容一致を確認。API 37/36の隔離releaseで起動・暗号SDK再開・WebRTC JNI各3件成功。Webの合成通話画面、公開更新・キャッシュ修復・オフライン再起動も確認した。

公開済みの検証版だが、Public Betaの公開条件がすべて完了した状態ではない。

- 過去の実機確認済み: Androidの通話合成UI、Direct逆方向・省電力の両側終了・再接続。今回の暗号SDK更新後の実機回帰は未確認。
- 後続の総合試験: 実アカウントのAndroid↔Web履歴同期、専用アカウントのDrive保存→消去→復元、iPhone/iPad PWA、TURN通話、実通知と長時間中断。
- 公開条件: API 26と現行CIのrelease試験、App Checkの登録・正規クライアント確認・段階的強制適用、運用と公開文書。
- 実験の次段階: Yosegiのサイズを減らせる条件と旧端末互換、Directの認証・製品経路への接続。
- iOSネイティブ: macOS/Xcodeでのビルド・実機検証、製品サービスへの接続。

## 読む順序

1. この文書で全体を把握する。
2. [CURRENT_STATUS](CURRENT_STATUS.md)で各機能の実装・確認・未了を確認する。
3. [ROADMAP](ROADMAP.md)で作業順序を確認する。
4. [STATE](STATE.md)で版ごとの変更・実機確認の記録を読む。
5. [MODULES](MODULES.md)と[PRODUCT_VISION](PRODUCT_VISION.md)で設計を確認する。
6. [SOURCE_PACKAGES](SOURCE_PACKAGES.md)で専用ZIPと全部入りの範囲を確認する。

上記は全専用ZIPに含む。詳細資料の一部と他プラットフォームの実装は全部入りで参照する。版は各ビルド設定、実装の有無は実コード、動作確認の範囲は最新の検証記録を正本とする。

最新の追加修正・検証範囲: [AUDIT_CODE_FOLLOWUP](AUDIT_CODE_FOLLOWUP_2026_10_10.md)。
