# Rinowaの現在地と資料の入口

<!-- docs-current: android=0.32.2 web=3.10.2 -->

**2026-12-23の現行コード:** Android 0.32.2 / Web 3.10.2。どちらも配布済み（リリースは作った時点で配る）。0.32.2 で、アプリの更新は裏では取得までにし、入れるのは利用者が押したときだけにした（[仕組み](APP_UPDATE.md)。Pixel 10 で確認）。外部の監査で見つかった、確認していない端末からのなりすましなど14件に対応した。内容と残りは [外部監査の記録](AUDIT_2026_12_23.md)。0.32.0 / 3.10.0 では、確認済みの端末にだけ印の入ったログインの証明を渡し、印の無い読み書きをルールとサーバーで断る（[仕組み](DEVICE_EMAIL_VERIFICATION.md)）。0.32.0 は Pixel 10 で、更新・ログインの切り替え・送信・圏外からの送信を確認した。その前の 0.30.1 / 3.8.1 は、全体の監査で見つけた送受信・同期・退会の不具合をまとめて直した。内容と残りは [監査の記録](AUDIT_2026_12_22.md)。送信の再開・動画の停止・書きかけの保存は Pixel 10 で確認済み。その前の版では、0.29.3 は、振幅制御の無い弱いモーター（Galaxy A23 5G など）で操作の触覚が何も振れなかったのを、振る長さの最短を30msにして直した。3.7.2 は、広い画面でトークが中央の細い列に寄っていたのを、背景いっぱいに使う並びに直した（相手は左端、自分は右端）。0.29.2 は、退会した人のメッセージを「…」ではなく「退」のアイコンと「退会したユーザー」で出し、そのアイコンを押しても読み込み中のままにならないようにした。3.7.1 は、確認し直した端末が再読み込みを繰り返し、最後に「新しい端末の確認」へ戻される不具合を直した。0.29.1 は、Android が最初に開いた瞬間に出していた通知の許可を、初回の案内の1ページに移した。0.29.0 / 3.7.0 は、初回ログインの案内を全画面のスライドにして、Android には自動更新の設定と許可のページ、どちらにも最後の「準備ができました」のページを足した。0.28.0 / 3.6.0 は、読めないメッセージをまとめて消す機能と、Android の自動更新が確認待ちで止まる不具合の修正。0.27.1 / 3.5.1 は、ワンタイム鍵を他人に全部消されても新しい相手から読める fallback key。0.27.0 / 3.5.0 は[会話の検索](SEARCH.md)。0.26.2 / 3.4.4 は、スマホを開かずに鍵を渡す仕組みと、旧形式向けの互換コードの削除。0.26.1 は写真が表示されないバグの修正、3.4.2 は鍵待ちのメッセージの表示と昔の通話記録の表示。3.4.3 は Firestore の読み取りの削減と、端末の取り消しが途中で落ちたときのやり直し。3.4.1 はサーバーの堅牢化。Rules を締める変更も本番へ反映済み（[STATE](STATE.md)）。0.26.0 / 3.4.0 では、運営用の管理者ページ（`https://rinowa.net/admin/`：全体の使用量、アカウントの利用停止・解除・削除）と、通話時間を数えるための応答時刻を追加した。停止・削除はエミュレータで通しで確認済み。実機での停止画面と通話時間の記録はこれから。

**2026-12-16の移行時点:** Android 0.25.2（`net.rinowa.app`）/ Web 3.3.2（`https://rinowa.net/app/`）。サーバーを XServer から CORE-X へ、ドメインを `rinowa.net` へ移し、Android のパッケージ名を `blog.nextlab.echo` から `net.rinowa.app` へ変えた。機能は 0.24.1 / 3.2.16 から変えていない。2026-12-16 に Pixel で、Google ログイン・Gmail への認証コード到達・Drive からの698件の復元を利用者が確認済み。通知・通話・写真・自動更新の実機確認はこれから。全167項目の[対応台帳](AUDIT_REMEDIATION_2026_10_09.md)と[検証・配布状態](AUDIT_VALIDATION_2026_10_10.md)は監査の正本。下の日付付きの記録は、その時点の版と旧URLを指す。

**過去の公開記録・Web 3.1.10:** スタンプの透明背景がダークテーマの吹き出し色で上書きされる問題と、スマホ表示の不要な余白を修正。合成データで390px/1280px・ライト/ダーク・送信/受信・連続表示をブラウザ確認。Androidは0.22.11のまま。

**過去の公開記録:** Android 0.22.11 / Web 3.1.9でバックアップ再取得削減、TURN期限前更新、origの30日失効/掃除、Web動画の区間取得を追加。詳細は [修正と試験範囲](BACKUP_TURN_MEDIA_FIXES.md)。実機では通話合成UI・native映像laneを両端末で確認、Direct逆方向3設定/省電力両側終了/再接続が成功。操作3項目も利用者が成功確認。Yosegi/Directの通常チャット送信は無効を維持。

確認日: 2026-10-11。コード、版別の検証記録、過去の利用者の実機確認を照合した。実装の存在と今回の動作確認の完了を区別する。

## 製品の状態

| 対象 | 状態 | 確認と限界 |
| --- | --- | --- |
| Android | 0.32.2。通常チャット・E2EE・写真/動画・スタンプ・リプライ・取り消し・通話・通知・Drive/ファイルバックアップを実装 | JVM294件・署名付きR8 release成功。ログインと Drive 復元は実機で確認済み。通知・通話・写真・自動更新はこれから |
| Web/PWA | 3.10.2。Androidと共通のアカウント・Firestore・暗号化方式で通信。スマホとPCの表示に対応 | 実SDKの合成通信・保存庫・認可・更新機構を検証。rinowa.net でのiPhone/iPad実機・実Drive復元・実通知・実TURNは残る |
| iOSネイティブ | SwiftUI画面と共有コアの試作 | 認証・実メッセージ通信・Olm/Megolm・通話・通知・Driveの製品接続は未実装。Web/PWAとは別物 |

APK配布とWeb公開は行っているが、Public Betaの公開条件をすべて満たした状態ではない。AndroidとWebは別の版系列。版の正本は [Android設定](../android/app/build.gradle.kts) と [Web設定](../web/package.json)。版別の証拠は [STATE](STATE.md)。

## 今回までに確認できたこと

- Androidの空白はSQLiteの初期設定失敗で履歴を保存できていなかったことが原因。0.22.7で修正し、We2/API 36の通常版で保存→完全終了→再起動後50件の再利用を確認。利用者から空白なしの報告。本文描画342msは描画処理の計測で、画面上の全アニメーション完了時間ではない。
- 同修正はアプリ単体106件・lintと、We2の合成データinstrumentation 6件が通過。API 26/37のR8有効release/JNI試験とは別。
- Android/Webの表示用本文キャッシュは最新60件、32トーク・合計32MB。Androidの先読みメモリは合計約4MB。写真・動画だけ空き容量に合わせて整理する。本文や暗号鍵を容量整理で捨てない。
- 認証メールはGmailへの到達を利用者が確認済み。登録完了メールも到達報告あり。全メール事業者での到達保証ではない。
- 音声通話の双方向音声・ミュート・スピーカーは以前の実機確認あり。最新版の戻る操作・再着信・ビデオ・TURN・画面消灯などを全部再確認したわけではない。

詳細: [起動表示](STARTUP_PRESENTATION.md)、[キャッシュ](CACHE_POLICY.md)、[既読](READ_RECEIPT_DELIVERY.md)、[通話](CALL_LIFECYCLE_FIXES.md)、[登録](ACCOUNT_ONBOARDING.md)。

## 名前と実装段階

| 名前 | 役割 | 現在 |
| --- | --- | --- |
| Sigil v1 | 暗号化 | 通常チャットへ投入済み。Olm/Megolmを使用。新端末は登録済みメールへの6桁認証を必須化。cross-signingと既存端末での承認は未実装 |
| Yosegi v1 | 内容を短く表す転送形式 | 凍結v1の暗号化本文試作とAndroid↔Web相互復号を確認。今回の1通/完全ID/Base64ではサイズ増加。通常送信はJSON、実験フラグ無効 |
| RinowaDirect / Yosuga v1 | 近距離の端末間経路 | Pixel/We2の3設定で各15ACK成功。Lab広告名をランダム化、LANの複数接続を修正。Cloud非待機・既定拒否のDirect-2試作あり。製品の本人確認・経路選択・Assetは未実装 |
| Shirube v1 / Mesh | 他端末を中継する経路 | 研究のみ。中継同意・TTL・認可・電池・悪用対策と実測が残る |
| 衛星向け経路 | 細い回線での送信 | 構想と検知コード。専用lifeline送信口・実衛星回線試験は未実装/未確認 |

Yosegiは暗号化や配信そのものではなく、今回の空白修正や配信高速化の原因でもない。通常チャットの内部形式を実SDKで比較し、今回の条件では転送量が増えるため送信を無効のまま維持する。Firestoreの外側の認可フィールドを維持し、暗号化する内部の短い本文JSONだけを置き換える案。旧端末・既存履歴との互換性、写真/動画/通話の表現、暗号化後の実サイズを測って採否を決める。過去の約78%削減を現在の通信全体の効果として使わない。実際の会話本文や鍵を測定・辞書生成・診断に使わない。

仕様: [凍結Yosegi v1](YOSEGI_V1_SPEC.md)（変更しない）、[通常チャット実験案](YOSEGI_CLOUD_EXPERIMENT.md)、[Direct設計](DIRECT_ARCHITECTURE.md)、[Direct脅威モデル](DIRECT_THREAT_MODEL.md)、[Mesh研究](RESEARCH_MESH.md)、[衛星](SATELLITE.md)。

## 次の順序と未了

①②の実環境総合試験は利用者の指示で後回し。今回進めた③④にも以下の未了が残る。

1. **追加変更を実機で確認する。** Android/Webの既読位置キャッシュ、Webの送信保留・通知再試行、画面共有・音声/ビデオ切り替え・Web着信音を実装。ローカル合成試験は通過したが、iPhoneの長時間中断事例の解消、Android↔Webの画面共有、OS許可・実通知は未確認。詳細は [通話](CALL_SCREEN_SHARING.md)、[既読](READ_RECEIPT_DELIVERY.md)、[通知](NOTIFICATION_DELIVERY_FIXES.md)。
2. **現行の重要経路を実環境で通す。** Android↔Web新端末同期、専用テストアカウントで実Drive保存→データ消去→復元、iPad/PWAの初回案内・通知・通話・TURN。メイン端末の履歴を消す試験は行わない。
3. **公開前の安全・運用条件を詰める。** 過去のPixel/API 37とWe2/API 36のR8 release起動・Olm再開・WebRTC JNI各3件は成功。今回のAPI 26/37 CIと実機結果の確認、App Checkの登録/配布方式/強制化、既存端末承認とcross-signing、既存SDK保存庫の再鍵化、退会後の保持・メディア参照者が残る場合の削除、障害復元リハーサル、Privacy Policy/Terms、通報・moderation、費用・負荷評価。新端末のメール認証は実装済みで、既存端末承認とは別。
4. **機能実験を進める。** [Yosegiの実験結果](YOSEGI_CLOUD_EXPERIMENT.md)と[Direct実測/次段階](DIRECT_EXPERIMENT_2026_10_09.md)を保存。通話合成UI、Direct逆方向・省電力両側終了・再接続は実機で成功。認証/通信路binding、Asset、Cloud比較、電池・圏外は残る。Labの`trustForTesting`を本人確認として流用しない。
5. **その後の拡張。** AndroidのCustom Sticker Composer、共有パック、Presence、ネイティブiOSの実サービス接続。Webには写真加工→カスタムスタンプ保存UIがあるため、両方とも未実装とは扱わない。Apple/LINEログインは外部登録未準備で未公開。

実装済みの強化: 会話/履歴のcursor pagination、UID単位の退会時ローカル消去と書き戻し防止、不正1件でバックアップ書庫全体を拒否、PHPの会話単位認可・quota/rate limit、WebのCSP/HSTS等。App Checkの強制化や実環境総合試験まで完了したと読み替えない。

旧ファイルの会話紐づけは、所有者が履歴を開いたときの段階的処理。全履歴を一括移行済みではない。Web動画は区間再生へ移行。全体取得となる保存/共有・互換動作、送信前のメディア加工などは大容量バッファが残る。

## 同期・バックアップの注意

同じアカウントでも過去の暗号化履歴には鍵が必要。読める既存端末または有効な鍵バックアップがあれば復元する。すべてを失った履歴はログインだけで戻らない。

Driveの保存先設定の共有と、Googleのアクセス許可は別。Androidの許可だけで別ブラウザにGoogleの許可を自動付与できない。バックアップは任意。新規パスワードは半角8〜16文字で英字・数字・記号を各1文字以上。旧PIN書庫の復元は維持。

Drive以外は暗号化ファイルを書き出して他の保存先へ置ける。OneDrive/Dropbox/iCloudへの専用自動連携、自前サーバーへの暗号化バックアップ保存は未実装。書庫は全メディア原本を複製するものではない。

## 正本と資料の分類

矛盾時は「実コード・最新の検証記録→下記の現行資料→日付付きの過去資料」の順。原則と凍結仕様は別に守る。過去の記録を現在の未実装一覧に使わない。

| 分類 | 資料 |
| --- | --- |
| 全体・順序 | 本書、[ROADMAP](ROADMAP.md)、[STATE](STATE.md)、[README](../README.md) |
| 原則・名前 | [PRODUCT_VISION](PRODUCT_VISION.md)、[PRIVACY_PRINCIPLES](PRIVACY_PRINCIPLES.md)、[NAMES](NAMES.md) |
| 現行セキュリティ | [CLOUD_THREAT_MODEL](CLOUD_THREAT_MODEL.md)、[ANDROID_HARDENING](ANDROID_HARDENING.md)、[WEB_HARDENING](WEB_HARDENING.md)、[RINOWA_SIGIL](RINOWA_SIGIL.md) |
| 現行機能と修正 | [WEB](WEB.md)、[登録](ACCOUNT_ONBOARDING.md)、[同期](SYNC_AND_BACKUP.md)、[保存先](BACKUP_OPTIONS.md)、[更新](WEB_UPDATES.md)、[viewport](WEB_TOUCH_VIEWPORT.md)、[通知](NOTIFICATION_DELIVERY_FIXES.md)、[取り消し](RETRACTION_READ_RACE.md)、[UI](UI_REFRESH_NOTES.md)、[UI比較](UI_REFERENCE_REVIEW_2026_10_07.md) |
| 基本設計・実装との差分あり | [STICKER](STICKER_ARCHITECTURE.md)、[MEDIA](MEDIA_ARCHITECTURE.md)、[CALLS](CALLS_ARCHITECTURE.md)、[HAPTIC_DESIGN](HAPTIC_DESIGN.md)、[ANALYTICS](ANALYTICS_SCHEMA.md)、[WIRE_FORMATS](WIRE_FORMATS.md) |
| 新端末のメール認証と将来の端末承認 | [HISTORY_DEVICE_APPROVAL](HISTORY_DEVICE_APPROVAL.md) |
| 研究・試作 | Yosegi/Direct/Mesh/衛星資料、[E2EE研究履歴](RESEARCH_E2EE.md)、[形式比較](RESEARCH_WIRE_FORMAT.md)、[経路研究](RESEARCH_ADAPTIVE_TRANSPORT.md)、[圧縮安全性](RESEARCH_COMPRESSION_SECURITY.md)、[HAPTIC_STRENGTH](HAPTIC_STRENGTH.md)、[IOS_PARITY](IOS_PARITY.md)、[MODULES](MODULES.md)、[research](../research/README.md) |
| 過去の記録 | [整理前ROADMAP](archive/ROADMAP_BEFORE_2026_10_08.md)、[2026-10-06リリース](RELEASE_2026_10_06.md)、[鍵事故記録](INCIDENT_2026-08-29_CRYPTO_DEVICE_ID.md)、outputs内の各版の変更点・検証 |
| 環境・保全 | [TOOLCHAIN](TOOLCHAIN.md)、[SIGNING](SIGNING.md)、[DO_NOT_DELETE](DO_NOT_DELETE.md)、[ANDROID_STUDIO](ANDROID_STUDIO.md)、[FIREBASE_SETUP](FIREBASE_SETUP.md)（初期手順を含む） |
| ソース配布 | [SOURCE_PACKAGES](SOURCE_PACKAGES.md)。Android・Web・iOSネイティブ試作・全部入りの4書庫 |

## 今回の資料整理

「E2EEなし」「通話・動画未実装」「自動バックアップなし」「Directは設計のみ」「iOSに画面コードなし」「本文キャッシュ200件」「新規バックアップはPIN」といった現在と食い違う説明を修正した。辞書32KBの初期案と8KBの凍結仕様を区別し、YosegiのFirestore導入禁止の対象を明確化した。凍結仕様・過去の計測値・版ごとのリリース記録は保持。整理の記録は [DOCUMENT_AUDIT_2026_10_08.md](DOCUMENT_AUDIT_2026_10_08.md)。

最新の追加修正・検証範囲: [AUDIT_CODE_FOLLOWUP](AUDIT_CODE_FOLLOWUP_2026_10_10.md)。
