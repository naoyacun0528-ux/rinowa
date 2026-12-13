# Rinowa Android 0.22.9

2026-10-09 / versionCode 100

## 修正

- 通話履歴を通常の吹き出しと同じ枠へ統合。同じ人の連続メッセージと角形状がつながる。
- 通話の直前に送ったメッセージの時刻・既読が消えないようにする。通話の時刻は共通枠で一度だけ表示する。
- 受信の通話もプロフィールアイコンの右側の余白を保つ。
- Direct Labの合成データを相手の応答まで計測。広告名を起動ごとのランダム名に変更し、LANの複数接続・書き込み競合を修正する。
- CIのR8試験を通常アカウントと別パッケージに分離し、本番Firebaseを初期化しない。

## 実験

Yosegi v1の読み取りと無効の送信フラグを追加。合成データのAndroid↔Web実SDK相互復号は成功したが、今回の1通・圧縮なし・完全ID・Base64形式では転送サイズが増えた。通常チャットは既存JSONを送る。

DirectはPixel/API 37→We2/API 36の3設定で各15ACKを確認。Cloud送信を待たせないルータ試作は既定で拒否し、通常チャットには接続していない。製品の本人確認・Asset転送・圏外動作は未実装/未確認。

## 確認と残る項目

- アプリ単体121件、lint、debug/releaseビルド。最終結果と署名・公開内容はVERIFICATION.jsonへ記録する。
- 隔離したR8 releaseでPixel/API 37とWe2/API 36の起動・Olm再開・WebRTC JNI各3件成功。API 26と現行CIは未確認。
- Webのスマホ/PC・標準/ダークの通話合成画面を検査し目視確認。
- Android通話合成UIの修正後実行、Directの逆方向・省電力の両側終了・再接続は夜へ延期。UI・触覚の実機確認済みとは扱わない。
- 通常アカウントと履歴は操作/消去していない。実Drive/PWAなどの総合確認は後回し。

詳細: docs/CALL_MESSAGE_PRESENTATION.md、docs/YOSEGI_CLOUD_EXPERIMENT.md、docs/DIRECT_EXPERIMENT_2026_10_09.md、docs/ANDROID_HARDENING.md。
