# 通話中の画面共有とカメラ切り替え

2026-10-08 / Android 0.22.8 / Web 3.1.5。

## 操作

- 音声・ビデオどちらの通話でも、接続後の「画面を共有」から開始。「共有を停止」で音声を続けたまま停止する。
- Androidは毎回OSの許可画面を表示する。対応OSでは共有するアプリまたは画面全体を選べる。許可結果を保存・再利用しない。
- Webはブラウザの共有先選択画面を使う。対応APIがある場合だけ共有開始ボタンを表示する。共有先選択はボタンのタップから直接開始する。
- ビデオ通話中は共有画面でカメラ映像を置き換え、共有終了後に共有前のカメラ状態へ戻す。共有画面は切り抜かず全体を表示し、鏡像にしない。
- 「ビデオに切り替え」で自分のカメラを許可してオンにする。「音声に切り替え」で自分のカメラをオフにする。相手のカメラを勝手にオンにしない。相手がカメラをオンにしていれば相手の映像は引き続き表示する。
- 共有するのは映像。通話のマイクは維持するが、他アプリやPCのシステム音声の共有は未対応。

## 対応範囲

| 環境 | 共有開始 | 共有映像の受信 |
| --- | --- | --- |
| Androidアプリ | MediaProjectionで実装 | 実装 |
| PCの対応Chrome / Edge / Safari等 | getDisplayMediaが利用可能な場合 | WebRTC通話が利用可能な場合 |
| iPhone / iPadのSafari・Chrome・PWA | 現在のブラウザAPI制限により未対応。ボタンを出さない | 対応。共有開始の可否とは分ける |
| AndroidのChrome等 | APIが利用可能な場合のみ。現在のChrome Androidは非対応 | 対応 |

仕様は [Android MediaProjection](https://developer.android.com/media/grow/media-projection) と [Screen Capture API](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia) を参照。OS名だけで決めずAPIの有無と実際の許可結果も確認する。

両端とも最新版を推奨。旧版の音声通話には映像用の接続がない場合があり、共有やカメラ追加は開始できない。既存の通話を切って作り直す処理は行わない。

## 実装

音声通話でもカメラを開かずsendrecvのvideo transceiverを確保する。カメラと共有映像は同じsenderのtrackを差し替えるため、通話の作り直し・音声の取り直し・SDPの再交渉は不要。既存の暗号化されたSDP/ICEとDTLS-SRTPを使用し、画像の保存や独自暗号は追加しない。cameraOn/screenSharingは通話当事者の状態メタデータ。

AndroidはmediaProjection型の専用foreground serviceが開始してから取得する。通知にも共有中と停止操作を表示する。OSの停止・画面ロック・許可失敗・通話終了で取得を止め、遅いコールバックで次の共有や通話を壊さない。ビデオ追加前に既存通話サービスへcamera型を追加する。共有解像度はアスペクト比を保ち長辺1280pxまで、15fpsを初期値としWebRTCの回線適応を維持する。

Java WebRTCのgetTransceiversは前回返したwrapperをdisposeするため、UIの対応判定には最初に確保したtransceiverを保持する。画面サイズ変更は使用中の125.6422.07のVirtualDisplay.resize経路を利用し、Android 14以降の許可tokenを再利用した再作成はしない。

## Web着信音

Rinowaを開いている場合はWeb Audioの着信音を鳴らし、応答・拒否・終了・画面の破棄で停止する。事前のタップ・キー操作で音声を有効にする。ブラウザの自動再生制限や端末の音量・消音設定を無視できるものではない。

閉じているPWAではOSのWeb Push通知を使う。通話通知はsilent=falseとrequireInteractionを要求するが、音の種類・継続時間・表示方法はOSが決める。Androidネイティブの継続着信音や全画面通知をWebだけで再現できるとは扱わない。閉じた状態の通知受信と、電話として鳴り続ける動作は区別する。iPhoneで後者を実現するにはネイティブのPushKit/CallKit経路が必要で、現行iOS試作には未接続。

push.phpのWeb向け着信にもUrgency=high、TTL=30秒を追加。従来はAndroid向けにだけ優先度と有効期限を指定していた。通知サービスへ優先配送を要求し、未配送の古い着信を期限切れにする。到達時間やOSの音量・消音を保証する指定ではない。参照: [WebKitのWeb Push](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)、[通知オプション](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerRegistration/showNotification)、[FCM WebpushConfig](https://firebase.google.com/docs/reference/fcm/rest/v1/projects.messages#webpushconfig)。

## 検証

Chromeのローカル実WebRTC接続で音声通話からの共有、カメラ追加、共有への置換、共有終了後のカメラ復帰、許可キャンセル、通話終了後の遅い許可結果による取得の解放を確認。マイクtrackが有効なまま接続が維持されることを検査した。着信音のユーザー操作による有効化と停止も確認。

実SDK・Auth/Firestoreエミュレーターの2ブラウザ間で暗号化音声/ビデオ通話、ビデオ→音声→ビデオ、ミュート・終了が通過。Windows Chromeの合成映像による試験で、Android↔Webの実回線・画面共有のOS許可・縦横変更・iPhone受信・実TURN・実着信音の聴感確認の代わりではない。

Androidの既存単体試験と画面サイズ計算試験が通過。同日Pixel/API 37とWe2/API 36で映像用接続・繰り返しJNI状態のinstrumentationを実行。受信offerでSDKが生成したvideo laneをsendrecvへ更新する修正後、両端末で成功。カメラ/実画面の取得や実回線共有の成功を意味しない。API 26/37のR8 CI結果も別途確認が必要。

PHP 8.3の合成エンドポイント試験で認証・会話参加・発信者の権限・rate limitと、実際に組み立てるFCM payloadのWeb/Android着信優先度・期限を検査。通常メッセージに着信の短い期限を付けないことも検査。実通知は送っていない。サーバーへ内容一致を確認して公開済み。

## Android 0.22.11 / Web 3.1.9

TURNの期限前更新とICE restartの継続交渉を追加。既存メディアtrackを維持し、発信者のみofferする。通信障害後は同一offerを再試行。[期限・試験範囲](BACKUP_TURN_MEDIA_FIXES.md)を参照。
