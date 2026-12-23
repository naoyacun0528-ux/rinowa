# ROADMAP

<!-- docs-current: android=0.32.2 web=3.10.2 -->

2026-12-16更新。全体の現在地と資料の入口は [CURRENT_STATUS.md](CURRENT_STATUS.md)、版ごとの確認は [STATE.md](STATE.md)。[整理前の記録](archive/ROADMAP_BEFORE_2026_10_08.md)は履歴として保管し、現行の作業指示には使わない。

## 現在地

Android 0.32.2 / Web 3.10.2 配布済み（[全体監査](AUDIT_2026_12_22.md)、[外部監査](AUDIT_2026_12_23.md)）。0.26.0 / 3.4.0 で管理者ページ（使用量・利用停止・削除）、3.4.1 でサーバーの堅牢化と Rules の締め直し。公式アカウントは[構想のみ](OFFICIAL_ACCOUNT.md)。2026-12-16 に CORE-X / `rinowa.net` / `net.rinowa.app` へ移行した（機能は 0.24.1 / 3.2.16 と同じ）。監査A〜G全167項目の判断は[AUDIT_REMEDIATION](AUDIT_REMEDIATION_2026_10_09.md)を参照。通常チャット・グループ・E2EE・写真/動画・スタンプ・通話・通知・登録・バックアップを実装。

We2の履歴キャッシュ保存→再起動後再表示は0.22.7で実機確認済み。既読キャッシュとWeb送信・通知保留の修正を実装し合成試験で確認。iOSの長時間中断や実通知での解消は未確認。続く依頼で画面共有・音声/ビデオ切り替え・Web着信音も実装。

## 1. 現行版の不具合と実環境確認

- [x] 移行後の実機確認: `net.rinowa.app` でのログイン（メール認証コード）、Drive からの履歴復元（2026-12-16、Pixel、698件）。
- [ ] 移行後の実機確認の残り: 通知、通話、写真、0.25.2 のログイン直後の表示。アプリ内更新は 0.25.1→0.25.2 を Pixel で確認済み。
- [ ] 移行の後始末: Firebase と OAuth から旧ドメインと旧パッケージを外す、旧アプリを端末から消す、CORE-X の旧フォルダと退避を片付ける、iOS 試作の bundle id。
- [x] 既読位置の端末保存、Web送信の永続オフライン保留の廃止、通知保留の保存・再試行、通知キーのオフ/オン再保存。
- [ ] iOS実機で長時間中断・スタンプ通知・本文表示を確認。未到着の新しい暗号鍵をPWA終了中に常時取得できる保証はない。
- [x] 通話中の画面共有とカメラ切り替え、Web起動中の着信音。CALL_SCREEN_SHARING.md。
- [ ] Android↔Web実機で共有許可・停止・回転・音声維持・iPhone受信・Web着信音を確認。
- [ ] 最新のAndroid↔Web新端末鍵同期。正常・鍵不足・旧端末オフライン・復帰・複数端末を確認。
- [ ] 専用テストアカウントで実Drive保存→データ消去→復元。元メディアの保存範囲も確認。過去0.19.3の手動復元成功は現行の総合試験の代替ではない。
- [ ] iPad/iPhone PWAの初回案内・再起動・受信・通知、Android/PCブラウザの対応。
- [ ] 最新通話の戻る操作、再着信、音声→ビデオ、消灯・他アプリ、TURN経由。以前の双方向音声成功は記録済み。
- [ ] Pixelの最新キャッシュ・既読・触覚回帰、We2の初期アニメーションの引っかかり。

## 2. 安全と運用の公開条件

- [x] CIにassembleReleaseとAPI 26/37のrelease instrumentation定義を追加。
- [x] Pixel/API 37・We2/API 36で隔離したR8 releaseの起動・Olmストア再開・WebRTC JNIを各3件確認。
- [ ] API 26と現行CI成功結果を確認。最新のCI成功は古いソースのため今回の保証に使わない。
- [x] UID単位の退会時キャッシュ・鍵・設定・復元履歴の消去と遅い書き戻しの防止を実装。
- [x] 新規SDK保存庫の鍵保護、通信待ちからのSDKロック分離、APIのアカウント失効検査、Drive接続記録の暗号化、配備の完全性/rollback。
- [x] 新端末は登録済みメールへの6桁コードで認証し、サーバーのtrustedDevices/Rulesで未認証端末の鍵公開と履歴要求を拒否。既存端末承認やcross-signingとは別。
- [x] 不正1件でBackupArchive全体を拒否、会話/履歴のcursor paginationを実装。
- [x] PHPの認証・会話単位認可・quota/rate limit、WebのCSP/HSTS等を強化。
- [ ] App Checkの配布登録・Play Integrity等の適用方式・強制化。コード準備を本番強制化と呼ばない。
- [x] 手動指紋照合・端末一覧・この端末の照合記録を実装（V-1/2/5）。
- [ ] 鍵変更警告V-3の最新版実機確認。
- [ ] 新端末の既存端末承認、cross-signing/V-4、信頼済み端末への鍵配布。SDKの暗号学的検証と旧クライアント移行、鍵回復を一緒に設計。HISTORY_DEVICE_APPROVAL.md。
- [ ] 旧平文データの移行範囲、メディアの参照数・保持期間・退会時削除方針。
- [ ] 運営側の障害バックアップ・復元リハーサル。
- [ ] Block/Report/Spam/Abuse対応、moderation、運用監視、費用・負荷評価。
- [ ] Privacy Policy/Terms、削除/回復/未成年利用の運用、Apple/Google配信要件。
- [ ] E2EE・鍵同期・バックエンドを含むレビュー。過去の指摘修正だけで全体レビュー完了とはしない。

自動バックアップはAndroidのOSスケジュールとWeb起動中の保存を実装済み。新規パスワードは半角8〜16文字の英字・数字・記号。OS停止中のWebで常時実行できるという保証ではない。

## 3. Yosegi v1

- [x] v1仕様凍結。変更せずv2で拡張する。
- [x] Kotlin/Swiftコア、JavaScript参照実装と固定vector、過去のFuzz/性能研究。
- [x] 通常チャットの暗号化本文試作、合成5ケースの実SDKサイズ比較、Android↔Web相互復号。YOSEGI_CLOUD_EXPERIMENT.md。
- [ ] 旧端末互換・全メッセージ種別・履歴/再送/取り消し/バックアップの確認。
- [x] 今回の圧縮なし/1通/完全ID/Base64形式は全ケースでサイズ増加。通常送信への適用を見送る。
- [ ] Directバイナリ/履歴単位など別の条件でCPU・電池・実転送量を再比較。
- [ ] 辞書8KBの生成/配布/版ずれ対応、電池測定。使う経路が決まってから。

全フラグは無効で、通常チャット未投入。Firestore外側の認可フィールドをblobにする案は禁止。内部の暗号化本文だけの置き換え実験は可能。実会話・鍵を研究に使わず合成fixtureのみ。過去の約78%削減は現行通信の結果ではない。

## 4. RinowaDirect / Yosuga v1

- [x] Direct-0設計・脅威モデル、クライアントmessageId。
- [x] Direct-1のNearby/LAN Labとnonce/整合性検査付きACK計測。Pixel/We2で3設定各15ACK成功、発見・接続・RTTを保存。
- [x] Lab広告名を起動ごとにランダム化、LANのaccept/並行書き込み/古い接続終了を修正。
- [x] Direct-2の既定拒否・Cloud非待機・重複到着効果の試作と単体試験。通常チャットには未接続。
- [ ] 夜に逆方向、省電力の両側終了、再接続とAndroid通話合成UIを確認。
- [ ] 2台でCloud比較のdiscovery/connection/message latency・成功率・再接続・電池を計測。以前の部分的接続記録を採用判断完了と扱わない。
- [ ] Direct-2: 暗号学的Identity、回転識別子・追跡対策、Asset転送、経路選択、Cloud fallback・重複防止、暗号文履歴保存。
- [ ] Direct-3: ネイティブiOSとAndroid↔iPhone。2026-08のOS/SDK制約は採用前に再確認。

LabのtrustForTestingを製品の本人確認に使わない。Directを無効にしても通常チャットが動くことを維持。独自暗号は作らない。

## 5. その後の機能

- Android Custom Sticker Composer。Webは写真加工・カスタムスタンプ保存を実装済み。背景除去・文字合成など完全なパリティは別途確認。
- 共有パック・保持と削除・moderation。スタンプ正本は現行Firestore Blobで、Cloud Storageではない。
- Presence。本文を扱わないDeveloper Console は、集計とアカウント管理だけ `rinowa.net/admin/` に作った。
- 公式アカウント（運営からのお知らせ・個別送信）。[構想](OFFICIAL_ACCOUNT.md)。
- 初回のチュートリアル。画面の大刷新のあとに作る。[構想](ONBOARDING_TUTORIAL.md)。
- ネイティブiOSへ実認証・鍵・通信・通話・通知・Driveを接続。macOS CI定義はあるが、最新結果・署名/実機配布は確認が必要。8月の画面配色一致を0.22.xの刷新完了と扱わない。
- Apple/LINEログインは外部登録未準備で未公開。
- Shirube/Meshは研究のみ。通常E2EEはあるがRelay固有の同意・認可・TTL・電池・悪用対策・実測が必要。
- 衛星専用送信口、Webの大容量ストリーミング、maskable icon等は後続課題。

## 資料を更新するルール

実装した項目を未着手のまま残さず、実装/自動試験/実機/公開を分ける。研究の候補値と現在の設定を混ぜない。凍結仕様・過去のベンチマーク・版別の証拠は改変せず、訂正と現在の参照先を明示する。

次の作業の計画（実機確認の手順・公開前の条件・設計が要る項目）: [NEXT_WORK_PLAN_2026_10_11](NEXT_WORK_PLAN_2026_10_11.md)。プライバシーポリシー・利用規約の草案: [DRAFT_PRIVACY_AND_TERMS](DRAFT_PRIVACY_AND_TERMS.md)。

最新の追加修正・検証範囲: [AUDIT_CODE_FOLLOWUP](AUDIT_CODE_FOLLOWUP_2026_10_10.md)。
