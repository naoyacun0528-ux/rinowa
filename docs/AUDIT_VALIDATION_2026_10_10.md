# 監査検証記録

## 2026-10-11: Android 0.23.5 / Web 3.2.6

追加修正の詳細と未了は[追加対応](AUDIT_CODE_FOLLOWUP_2026_10_10.md)、167項目それぞれの判断は[現行台帳](AUDIT_REMEDIATION_2026_10_09.md)を参照。

- Android JVM **227件**（app180 / analytics7 / wire36 / haptics4）、失敗・エラー・skip0。debug/release Lint成功。新しい復号結果の分類も実読み取りへ接続して試験。
- 署名付きR8 releaseとdebug/R8 instrumentationをビルド。端末でのinstrumentationは未実行。
- Web `npm test`成功。実ChromiumのIDB commit/abort/版変更/2タブ競合、SDK暗号・履歴同期・復元・205会話・写真・合成720p動画・スタンプ・実WebRTCの音声/映像切替を確認。Java TinkとWebCryptoの6サイズ境界の互換も成功。
- Web130＋独立Rules132＝**262検査**成功。PHP8.5.9で**16試験群・47ファイル構文検査**成功。
- Web61モジュールの構文検査成功。実機/本番専用を含む61本すべての実行成功とは異なる。
- 公開配布ディレクトリの実ファイルを棚卸しし、ソースZIPとdebug APKなしを確認。

- 更新試験: 旧ワーカーによるキャッシュ削除を再現し、修復と失敗時の再実行に成功。使用中の下書きを維持して新版を準備し、次の起動で反映。設定からの不完全更新拒否・再試行・オフライン再起動も成功。古い試験fixtureの登録処理/更新API模擬を現行方式へ修正し、製品の不具合とは区別した。

### 配布・公開状態

Android **0.23.5** / Web **3.2.6**と共通PHP・Firestore Rulesを公開済み。

- 製品APK: 28,609,491バイト、SHA-256 `8323eeb83038f5ae74997bea226045b27ae1bc74fcd3e8ed5f9c004acb7d7c08`。製品証明書 `5315501dd08320a35ea841b4ee48b7c5cb5627e1bffa67d4493591adc4385ff9`で検証。版固定/latestの実HTTPも同じ内容を確認。
- Web revision: `ca8cfa1a12711718da4f`。公開manifest **18ファイル**のサイズ/SHA-256が一致。独立した未ログインChromiumで、実公開HTML/asset・CSP/HSTS・WASM・現行アイコン・standalone manifestを確認。更新ページ/設定の版表示、欠落キャッシュ修復、オフライン再起動、更新ループなしを確認。
- Rules: 公開前のソースを私有領域へ退避し、現行hashが変わっていない場合だけ置換。公開済みソースSHA-256は `5162daa84424bd7e25df169001e1c15061edff910046809ac7dc30cc24771a81`。既存索引は変更していない。
- API5経路は未認証要求を401/403で拒否。`.env`/`.git`、debug APK/source ZIPの直接URLとdownload経由も拒否。debug/smoke APKとソースZIPを公開フォルダーへ置かない。
- ソースはAndroid/Web/iOS試作/全部入りを分け、共通の全体像・対応台帳・追加対応を同梱。4書庫のファイル名・全テキスト・バイナリ中の固有名・PNGメタデータ・秘密ファイル・スコープ境界・元ソース一致を検査し、問題0件。Android399 / Web309 / iOS98 / 全部入り801エントリー。AI作成者名・利用者固有名の痕跡は検出されなかった。
実機、Safari/PWA、実Drive復元、実TURN、App Check/IAM/資格情報の運用設定は今回も未検証。ネイティブiOSは試作。全167項目完了・Public Beta全条件達成を表す版ではない。

---

## 0.23.4 / 3.2.5の監査検証記録（過去）

2026-10-10。全167項目の判断・修正内容・未了は[A〜G対応台帳](AUDIT_REMEDIATION_2026_10_09.md)を参照。直近の退会時Drive選択・新端末6桁メール認証・Safari再認証を保持して追加修正した。

## 通過した試験

- Android: JVM197件（app150・analytics7・haptics4・wire36）、51 suite、失敗・エラー・スキップ0。app/core:hapticsのLint、製品用の署名付きR8 releaseビルドと署名検証が成功。依存検証strictで隔離release本体とinstrumentation APKもビルドした。instrumentationは実行していない。
- Firestore: standalone132件＋Web側85件＝217検査。会話認可、認証provider、未認証メール、新端末の信頼記録、取り消し、通話、メールボックス、端末ID、型・サーバー時刻・余計なフィールドを検査。
- Web: productionビルド、実SDKの合成チャット・返信・リアクション・写真加工/保存・720p動画・スタンプ・音声/ビデオ切替・プロフィール・暗号バックアップの試験を通過。履歴はメールコード確認後に9個の暗号化断片で配送することを確認。
- Webの保存庫: 非抽出鍵による新規SDK庫の保護、localStorage消去後の再開、鍵/オーナー改ざん拒否、既存庫の互換、Web Locks非対応時の拒否を確認。退会時のIndexedDB/別タブ消去、他UIDの維持、遅延書き戻し拒否も通過。
- Webの表示・運用: 205会話のcursor pagination、2560pxを含む幅/コントラスト、バックアップ無変更時の本文再取得0、中継限定RTC設定とTURN未準備時の拒否、更新後のICE設定維持を確認。
- PHP: 公開ディレクトリ外の合成fixtureでPHP8.5.9を使用し、40ファイルの構文検査と12 suiteが成功。quota、HTTP Range/所有者、認証、TURN期限、受信先メール制限、端末認証、FCM登録削除、Drive記録の暗号化/改ざん/移行/鍵喪失、アカウント失効、配備の完全性/競合/rollback/保持を確認。App Checkは標準SDK初期化・不正トークン拒否を合成資格情報で検査し、実クライアントの認証成功とは区別する。
- CI仮設定生成: 通常実行・既存設定・新規CI出力の3条件を確認。ローカル/CI Web試験のエミュレーター指定を明示し、意図しない本番接続を拒否する。
- Web更新: 未告知時の60秒定期要求なし、処理中の準備延期、取得失敗からの復帰、現在画面/入力の維持、古いワーカーのHTML修復、オフライン次回起動、設定からの手動更新を確認。旧版のインストール・同版別revision・中断した準備による巻き戻しを拒否する試験も通過。

## 公開状態

Android 0.23.4 / Web 3.2.5と共通PHPを公開済み。実際の公開先で以下を確認した。

- Firestore Rules: 直前の公開ルールを非公開で退避し、差分照合後に反映。公開ソースのSHA-256が`84a177923fcbbb2b37202ade457e28910f23ee10c9df1ca0149347c6db91873e`と一致することを確認。
- Firestore索引: 設定中の5複合索引がすべてREADY。`messages(senderId,sentAt,retractedAt)`を追加し、`stickers.bytes`と`messages.text`の単一フィールド索引除外を確認。既存索引の一括削除はしていない。
- Android: `rinowa-0.23.4-release.apk`のSHA-256は`6289029c502f4f7cbbd525e4fe4ed222e15b200469253d1f1f21d35d1fef49a9`。製品署名を検証済み。debug/smoke APKは公開対象に含めない。
- 公開APK: 版固定リンクとlatestリンクの28,545,939バイトが上記SHA-256に一致。変更点MDと名前制限付きdownload.phpも公開。
- 公開Web: 3.2.5 / revision `7afbeb7a59c265d9bc07`。manifestの18ファイルがサイズ/SHA-256に一致。未ログインの独立ブラウザで更新・欠落キャッシュ修復・オフライン再起動・設定の版表示・更新ループなし・現行アイコンとstandalone manifestを確認。
- HTTP: アプリHTML/worker/資産/更新ページのCSP・HSTS・nosniff・frame制限を確認。5つのAPIは未認証要求を401/403で拒否。debug APK/ソースZIPのdownload要求、`.env`/`.git`、一時実行環境検査ファイルの跡地は404。
- 実HTTPのPHPは8.5.9で、私有領域のFirebase SDK autoloadを確認。一時検査ファイルは削除済み。更新ページに残った旧CSPを置き換え、親WordPressのrouting/error文書が存在しないURLを500へ変える設定継承も修正。今回のrouting/headers変更はホスト設定で、告知済みJS/WASM/HTMLの内容とrevisionは変えていない。

## 今回未検証・残る作業

Pixel/We2での今回のAPK、API26/37の今回のCI実行、iPhone/iPadの今回のPWA、Android↔Web画面共有・ICE再交渉・長時間TURN、実Google Driveの保存→端末消去→復元、実通知、クラウドIAM・APIキー制限・App Check enforce・資格情報のローテーション。Windows ARMホストではAndroid emulatorを実行できていない。

既存SDK保存庫の再鍵化、cross-signing/SAS、全メタデータschema、巨大クラスの分割、500MB級メディアの送信/保存の全体バッファは残る。端末内の非抽出鍵は、同じoriginで実行するXSSからの防御を保証しない。Public Betaの全条件を満たした状態ではない。

過去の実機成功を今回の更新後の合格として転記しない。メインアカウントや実履歴の消去試験は行っていない。

## 試験時の問題と処置

初期のローカルWeb試験の環境変数漏れにより、合成アカウント1件が本番Firebase Authに作られた。試験で作ったアドレスと作成時刻に限定してその1件を削除し、実利用者のデータは削除していない。
以後はローカル起動に`VITE_FIREBASE_EMULATOR=1`を必須化し、実サービスへのローカル接続は`VITE_ALLOW_LIVE=1`の明示指定を必要にした。最終の通信・認可試験はエミュレーターを使用。

配備用サービスアカウントでは索引作成が403となることを確認し、権限を拡大せず既存のFirebase CLIログインで索引を配備した。

検証ログ・署名記録・mapping・非公開退避・書庫走査結果はoutputs内のローカル成果物へ保存し、公開ソースには含めない。Android/Web/iOS試作/全部入りの専用書庫は必要な共通資料と固定ベクタを同梱する。
