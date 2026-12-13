# Googleドライブ以外のバックアップ候補

2026-10-06時点。Googleドライブを使わずにRinowaを利用できる。バックアップ未設定では端末の保存領域が失われると復元できない場合がある。設定済み・保存成功・その端末の復元用鍵が収録されているかは別の状態として扱う。

## 現在使える方法

Rinowaのアカウント→バックアップから暗号化された.backupファイルを保存・復元できる。自分でPCや外部ドライブ、任意のクラウドへ保管する。ファイルには開いた履歴とSDKの復元用鍵を含むが、画像・動画の元バイト列を全て同梱する方式ではない。

**2026-10-09追加修正（Android 0.22.11 / Web 3.1.9）:** Androidも読めない対象履歴が1件でもあれば保存を中断し、既存の完全な書庫を維持する。変化のない会話の履歴を暗号化コピーから再利用し、毎回すべての本文を取得する負荷を減らした。初回と変更会話は全件取得が必要。詳細と確認範囲は [追加修正](BACKUP_TURN_MEDIA_FIXES.md)。

iPhoneのファイルアプリではiCloud Driveのほか、OneDriveやDropboxなども保存先として使える。手動で移動・保管する方法であり、Rinowaからの直接自動連携ではない。[Appleの説明](https://support.apple.com/ja-jp/102238)

## 直接の自動連携を追加する候補

| 候補 | 必要な追加作業と条件 |
|---|---|
| OneDrive | Microsoftへのサインインと専用フォルダへの許可を使う。Rinowaのアプリ登録と連携実装が必要。[Microsoft公式](https://learn.microsoft.com/ja-jp/graph/onedrive-sharepoint-appfolder) |
| Dropbox | アプリ専用フォルダへ許可を限定できる。Rinowaのアプリ登録とOAuth連携実装が必要。[Dropbox公式](https://docs.dropboxapi.com/dropbox-api/docs/developer-resources/developer-guide) |
| iCloud / CloudKit | Webからアプリ用の専用データ領域を使用するAPIがある。Apple Developer Programの準備とCloudKitコンテナ・Web認証の実装が必要。iCloud Driveの任意のフォルダへ直接書く機能とは別。[CloudKit JS](https://developer.apple.com/documentation/cloudkitjs)、[準備条件](https://developer.apple.com/documentation/cloudkit/enabling-cloudkit-in-your-app) |

これらの直接連携は未実装。登録したサービスのアカウントがない人の解決には、別サービスを増やすだけでは不十分。

## Rinowa専用保存をXServerに作る案

既存のバックアップ暗号形式を用い、端末で暗号化したファイルだけをXServerへ保存する方式を追加する案。Googleなどの別アカウントを必要とせず、Rinowaへのログインと復元用パスワードで使う構成を設計できる。

実装前に、本人以外の取得・削除を拒否する認証、端末ごとの保存の競合、容量・世代数、破損検査、サービス終了時の持ち出し、サーバー側の二重保存と復旧方針を決める。サーバーは本文・暗号鍵・パスワードを読まず、復元や分析のために平文を取り出す経路を作らない。独自の暗号方式は追加しない。

Google不要の自動保存を目指す場合にはこの案が候補。まだ実装・有効化していない。
