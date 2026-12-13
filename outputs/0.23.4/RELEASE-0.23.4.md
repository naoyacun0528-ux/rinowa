# Rinowa Android 0.23.4

2026-10-10 / versionCode 107 / Android 8.0以上・arm64

## 変更

- 0.23.1〜0.23.3の退会時Googleドライブ選択、新端末の6桁メール認証を保持して監査修正を統合。
- 暗号SDKのロックを通信待ちから分離し、鍵配布中に本文の復号を妨げる経路を削減。
- 新規の暗号鍵保存庫をランダムなパスワードで保護し、パスワードの控えもKeystore/Tinkで暗号化。既存保存庫は身元と履歴を維持して継続。
- 既読の書込失敗を最大5回再試行。未読数は変更のない会話で再利用し、取得失敗で0へ戻さない。
- リポジトリの処理取消を統一。本文と返信の二重処理、到達不能な表示分岐を整理。
- 退会のUID別消去範囲を明示し、他アカウントを巻き込まない試験を追加。
- 写真ビューアのTalkBack操作、認証の型・Activity引数、表示設定の保存失敗処理を修正。
- 触覚APIのバージョン判定と権限、依存宣言を整理。Gradle依存とwrapperのSHA-256検証を追加。

## 検証

JVM試験197件、app/core:hapticsのLint、署名付きR8 releaseビルドが成功。隔離release instrumentation APKもR8有効・依存検証strictでビルド成功。実機でのinstrumentation実行・触覚・着信・音声品質は今回未確認。

## 残り

既存SDK保存庫の再鍵化、cross-signing/SAS、App Check強制適用、実DriveとiPhone/iPadを含む実環境総合試験は未完。監査167項目の判断は同梱資料のAUDIT_REMEDIATION_2026_10_09.mdを参照。Yosegi/Directの通常送信は無効のまま。
