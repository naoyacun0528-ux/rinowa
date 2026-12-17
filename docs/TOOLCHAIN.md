# 使っている道具とバージョン

2026-10-10にビルド設定・依存検証・サーバー試験環境を更新。開発機・OS・CLIの一覧には以前の観測値も含み、一般に配布される最新版の保証ではない。
依存ライブラリの正本は `android/gradle/libs.versions.toml`。ここが食い違ったら向こうが正しい。

## 開発機

| もの | バージョン |
| --- | --- |
| Windows 11 Home (ARM64) | 10.0.26200.9168 |
| リリース用PowerShell | 7（UTF-8のスクリプトと資料を扱うため。2026-10-09の梱包確認環境） |
| Git | 2.55.0 |
| Node.js | 26.7.0 |
| npm | 11.19.0 |
| Firebase CLI | 15.27.0 |

## Android のビルド

| もの | バージョン |
| --- | --- |
| Android Gradle Plugin | 9.3.1 |
| Gradle | 9.7.0（wrapper） |
| Kotlin | 2.4.10 |
| JDK | Microsoft OpenJDK 25.0.4 (LTS) |
| Java 互換性 | ソース・ターゲットとも 21 |
| compileSdk / targetSdk | 37 |
| minSdk | 26（Android 8.0） |
| Build Tools | 36.0.0、37.0.0 |
| Platforms | android-37.0、android-37.1 |
| Android SDK Command-line Tools | latest |
| adb | 1.0.41 (37.0.1) |

## Android の依存ライブラリ

| もの | バージョン | 何に使うか |
| --- | --- | --- |
| Compose BOM | 2026.08.00 | 画面全部 |
| androidx.core-ktx | 1.19.0 | |
| activity-compose | 1.13.0 | |
| lifecycle | 2.11.0 | |
| navigation-compose | 2.9.8 | |
| datastore-preferences | 1.2.1 | |
| kotlinx-collections-immutable | 0.5.1 | Compose に渡すリスト |
| kotlinx-coroutines | 1.11.0 | |
| Firebase BOM | 34.17.0 | Auth・Firestore・Messaging |
| google-services プラグイン | 4.5.0 | |
| Credential Manager | 1.6.0 | サインイン |
| googleid | 1.2.0 | Google サインイン |
| play-services-base | 18.9.0 | |
| play-services-auth | 21.4.0 | ドライブの認可のみ |
| play-services-nearby | 19.3.0 | Direct（検証中） |
| matrix-rustcomponents crypto-android | 26.05.12 | Olm / Megolm（E2EE 本体） |
| Tink | 1.18.0 | AES-GCM-HKDF-STREAMING（写真・動画の暗号化） |
| Media3 | 1.8.0 | Transformer で 720p 変換、ExoPlayer で再生 |
| WebRTC (io.github.webrtc-sdk) | 125.6422.07 | 通話 |
| Coil | 2.7.0 | |
| exifinterface | 1.4.1 | |
| JUnit | 4.13.2 | 単体テスト |
| org.json | 20250107 | 単体テスト用の実装（端末の org.json はテストでは常に例外を投げるため） |

## iOS 側（Windows 上で書いている共有コア）

| もの | バージョン |
| --- | --- |
| Swift | 6.3.3（aarch64-unknown-windows-msvc） |
| swift-tools-version | 5.9 |
| swift-crypto | 3.0.0 以上 |

## ルールのテスト

| もの | バージョン |
| --- | --- |
| @firebase/rules-unit-testing | ^5.0.0（Webは^5.0.2） |
| firebase (JS SDK) | ^12.0.0 |

Firestore エミュレータ上で `rules-tests/run.js` を走らせる。CIは `VITE_FIREBASE_EMULATOR=1` と `FIRESTORE_EMULATOR_HOST` を明示し、本番Authへの誤接続を防ぐ。

Gradleの依存SHA-256は `android/gradle/verification-metadata.xml`、wrapper ZIPの公式SHA-256は `gradle-wrapper.properties` で検証。新たな依存は供給元を確認した上で個別のハッシュを追加する。初回取得そのものの信頼と署名検証まで保証する仕組みではない。

## 実機とCIエミュレータ

| 端末 | Android | API |
| --- | --- | --- |
| Pixel 10 | 17 | 37 |
| arrows We2 (F-52E) | 16 | 36 |

CIはUbuntuのx86_64エミュレータでAPI 26と37を対象に、R8を有効にしたreleaseの起動・WebRTC/JNI・暗号ストアの開閉を試験する。
実機の触覚・着信・音声品質をこの試験で代用しない。ローカルWindows ARM64では実行していない。

## サーバー

CORE-X 上の PHP（`server/` 以下）。`rinowa.net/api/` に置き、PHP 8.4 で動かす（理由は `server/api.htaccess`）。
写真・動画の保管庫、push の中継、ICE サーバー情報の配布。

今回のサーバー試験はPHP 8.5.9（CLI）で実施。現在の私有SDKはPHP 8.4.1以上を要求する。PDO SQLite・curl・opensslを使用。App CheckにはKreait Firebase Admin SDK、公開鍵のキャッシュにはSymfony Cacheを使用し、依存はserver/composer.jsonで管理する。SSH既定のphpコマンドと公開HTTPの実行環境を同一と推測せず、デプロイ設定のPHP実行パスを指定する。

## 2026-10-11の追加検証環境

- Kotlin構文木検査はテストだけにcompiler-embeddable 2.4.10とkotlin-reflect 1.8.21を使用。製品APKに追加しない。
- Web試験動画はffmpeg/ffprobeで合成し、CIにもffmpegを追加。個人の動画をfixtureに使わない。
- Firebase CLIは試験側に15.33.0を固定。上の15.27.0は以前の開発機の観測値。
