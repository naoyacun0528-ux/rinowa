# SYNC AND BACKUP

> **Device can be replaced. Account persists.**

端末依存アプリにしない。故障・機種変更・アプリ再インストールのあとでも、
プロフィール・設定は再ログインで同期する。暗号化履歴には既存の鍵・読める同一アカウント端末・有効な鍵バックアップのいずれかが必要。
現行版の新端末認証は登録メールの6桁コード。[方式と限界](HISTORY_DEVICE_APPROVAL.md)を参照。0.23.4 / 3.2.5以降の新規SDK保存庫は追加の鍵で保護するが、既存庫は安全な再鍵化ができるまで従来方式で継続する。

このドキュメントは [PRIVACY_PRINCIPLES.md](PRIVACY_PRINCIPLES.md) に従属する。

---

## 1. SYNC / BACKUP / CACHE を混同しない

UI でも内部設計でも、この3つは別物として扱う。混ぜると必ず事故が起きる。

| | 目的 | 失われたら | ユーザーから見た意味 |
|---|---|---|---|
| **SYNC** | 複数端末とクラウドで**現在の状態**を揃える | 端末間でズレる | 「どの端末でも同じ」 |
| **BACKUP** | 誤削除・障害から**過去の状態**を復元する | 戻せなくなる | 「消しても戻せる」 |
| **CACHE** | 再取得可能なデータをローカルに置いて速くする | **何も失われない** | （見えなくてよい） |

さらに区別が必要なもの:

- **ユーザー向け Account Sync**（本人のデータを本人の新端末へ）
- **運営側 Disaster Recovery Backup**（サービス障害からの復旧）

この2つは目的も権限も別である。**後者を理由に前者の範囲を広げない。**

---

## 2. データの性質ごとに同期方法を分ける

「全部を丸ごとバックアップ」はしない。性質が違うものを同じ扱いにすると、
不要なものまでクラウドへ送ることになる。

| データ | 方式 | 備考 |
|---|---|---|
| Account | Firebase Authentication 等 | |
| Profile | **Cloud sync** | 表示名、アイコン |
| User settings | **Cloud sync** | appearance / notification / **haptic** / privacy / accessibility |
| Friends / Relationships | **Cloud sync** | |
| Groups | **Cloud sync** | |
| Sticker ownership | **Cloud sync** | `ownedStickerIds` / `favoriteStickerIds` / `recentStickerIds`。**画像本体ではなく参照情報** |
| Custom Sticker Master Asset | **Firestore Blob** | 現行正本、200KB上限。→ [STICKER_ARCHITECTURE.md](STICKER_ARCHITECTURE.md) |
| Local Sticker Cache | **同期しない** | 新端末では必要になったものから再取得 |
| Feedback / Votes | Cloud sync（アカウントに紐づく範囲） | |
| Message history | §5 を参照 | Firestoreの暗号文＋端末の鍵 |
| **Analytics / Diagnostics** | **完全に別系統** | §6 |

**触覚設定が同期対象である**ことは意図的である。
時間をかけて調整した強度設定が機種変更で消えるのは、この製品では体験の損失にあたる。

---

## 3. 新しい端末での復元

```
新端末
  ↓  ログイン
Authentication
  ↓
Profile 取得
  ↓
Settings 復元
  ↓
Friends / Groups 復元
  ↓
Sticker ownership / Pack manifest 取得
  ↓
必要な Asset だけ lazy download
  ↓
通常利用開始
```

**スタンプを100個持っているからといって、ログイン直後に100個落とさない。**
ログインが「待ち時間」になってはいけない。

取得の優先順位:

1. Favorites
2. 最近使ったもの
3. いま開いている会話に出てくるもの
4. 残りは実際に使うとき

---

## 4. Local Sticker Cache はバックアップしない

再取得できるものをバックアップに含めない。
Android の auto backup 対象からも除外する（`filesDir/stickers/` を含めない）。

理由は容量ではなく**正しさ**である。
キャッシュを復元すると「古い実体」が新端末に載り、
クラウド上の正本と食い違ったまま気付けない状態を作りうる。

---

## 5. 現在の暗号化履歴と復元

本文はOlm/Megolmで暗号化しFirestoreに保存。写真・動画の鍵も暗号化本文に含める。SDK鍵ストアと表示用本文キャッシュは別。

同一アカウントの読める既存端末からSDK経由で鍵を同期する。cross-signingの承認制ではなく、強化案はHISTORY_DEVICE_APPROVAL.md。鍵を全部失い有効なバックアップもない場合、ログインだけでは履歴を復元できない。

鍵を含む書庫を端末で暗号化してDriveまたはファイルへ保存する。メディア原本を全部複製する完全なファイルバックアップではない。独自暗号・運営による復号・鍵の平文保管は導入しない。限界はCLOUD_THREAT_MODEL.md。


## 6. ユーザーデータと Analytics を分離する

**Cloud Backup を導入することは、管理者が本文を読める理由にならない。**

これは [PRIVACY_PRINCIPLES.md](PRIVACY_PRINCIPLES.md) の第1原則の再確認である。
バックアップが増えても、禁止事項は1つも緩まない。

アーキテクチャ上も論理的に分離する。

```
┌─ User Content / Account Data ─┐      ┌─ Analytics / Diagnostics ─┐
│  メッセージ                    │      │  イベント（数値と enum）    │
│  スタンプ資産                  │  ✕   │  クラッシュ                │
│  プロフィール・設定             │ 交わ │  パフォーマンス            │
│  復元のためにある               │ らない│  改善のためにある          │
└───────────────────────────────┘      └───────────────────────────┘
```

Developer Console はサービス運営と UX 改善のためにある。
**ユーザーの Cloud Backup を覗くためのものではない。**
Console から User Content 側へ到達できる経路を作らない。

管理画面で使ってよいのは次に限る。

```
message count / character count / active duration / feature interaction
latency / success・failure / crash / version / haptics usage
```

文字数は**クライアントで計算して数値だけ**送る。本文は渡さない。

---

## 7. ユーザー向け「Account & Cloud」画面

> **「クラウドへ何を保存しているのか分からない」状態にしない。**

設定画面に `Account & Cloud`（または `Rinowa Cloud`）を設ける。

表示候補:

```
Account sync        有効 / 無効
Settings sync       有効 / 無効
Custom stickers     12 個
Groups              3 件
Last sync           2 分前
Storage used        1.4 MB
```

さらに将来:

- **Download my data** — 保存されているものを自分で取り出せる
- **Delete cloud data** — クラウド上のデータを消せる
- **Delete account** — アカウントごと消せる

これは [PRIVACY_PRINCIPLES.md](PRIVACY_PRINCIPLES.md) の
`Privacy → Analytics Data` 画面と対になる。
**片方は「何を測っているか」、もう片方は「何を預かっているか」を見せる。**

---

## 8. Firebase の使い方

現在の採用はAuthentication / Cloud Firestore / Cloud Messaging / Analytics。認証メール・通知補助・メディアにはXServerのPHPを使用する。スタンプはFirestore Blob、写真・動画はXServer。

Cloud Storage / Cloud Functions / Crashlyticsを使用済みと扱わない。App Checkは導入コード・監視があるが通常配布での強制化は未了。必要性と配布方式を確認してから有効化する。

---

## 9. 運営側バックアップ（Disaster Recovery）

実ユーザーデータがある段階。運営側の障害復元手順と復元リハーサルは未完了。

- database backup
- scheduled backup
- restore procedure（**復元手順を書いただけで終わらせず、一度実際に試す**）
- storage durability
- 誤削除時の対応手順

「バックアップを取っている」と「復元できる」は別である。
試していない復元手順は、無いのと同じと扱う。

---

## 10. 未決事項（勝手に決めない）

- **Account recovery のセキュリティ** — 端末を失った人をどう本人確認するか。
  ここを緩めると、なりすましでアカウントを奪える経路になる
- **Cloud data retention** — 退会後にデータをいつまで保持するか
- **履歴・メディアの保持と削除・復元範囲** — 現在の暗号文保存を前提に旧データ移行と参照者が残る場合の削除方針を決める
- **Download my data の範囲と形式**
- **未成年利用に関する扱い** — 公開段階で利用条件と運用を検討する
  （→ [ROADMAP.md](ROADMAP.md)）


## 11. 2026-10-05の実装（Android 0.20.12 / Web 0.2.2）

同期方式の説明。キャッシュ上限と最新検証はCACHE_POLICY.md、STARTUP_PRESENTATION.mdを優先する。履歴の暗号文はFirestoreに保存し、鍵はMatrix SDKの端末内ストアに保存。同じアカウントにログインした新端末の依頼を、同じアカウントの読める旧端末が監視する。SDKの部屋鍵エクスポート・暗号化エクスポート・Olm暗号化の端末間送信・SDKのインポートを使用し、自作の暗号方式は加えない。
ログイン済み本人端末は過去の鍵の同期先になる。サーバーの本人専用設定に置くのは依頼識別子、端末の公開識別子・公開鍵、作成時刻のみ。鍵ファイルの復号用に生成したランダム値もOlm暗号文の内側だけに含め、平文でサーバーへ置かない。これはクロス署名済みの端末承認ではない。
旧端末が最新版でオンラインになるまで同期は待機する。旧端末の鍵もバックアップも失われている場合は本文を復元できない。通常の履歴同期にGoogleドライブとバックアップパスワードは不要。
Drive保存先（Googleアカウントの識別子・メール）は本人専用アカウント設定で共有するが、OAuthトークンとバックアップパスワードは共有しない。Androidで取得済みの許可は起動時にも共有設定へ移行する。新規作成のバックアップパスワードは半角8〜16文字で英字・数字・記号を各1文字以上必須とし、復元は既存の暗証番号にも対応する。
Androidの会話キャッシュはアカウントと会話ごとに、表示済みの末尾60件まで端末内SQLiteへ保存。最大32会話・32MB、会話ごと4MB。表示は保存を待たない。Android OSバックアップから除外し、サーバーへキャッシュを送らない。新着はFirestoreで監視し、手元で復号済みの本文を再利用する。新着を先に復号し、鍵が来た時点で再試行する。既読は表示済みの位置を上限とし、未復号の新着を開く前に現在時刻で進めない。
iOSネイティブは画面試作で、この同期経路はまだ未実装。iPhoneからの利用はWeb版が対象。


## 2026-10-05: 登録と自動保存

Android 0.21.0 / Web 3.0.0の実装、利用者が操作する条件、確認済みと残件の正本は `docs/ACCOUNT_ONBOARDING.md`。Webの起動キャッシュは画面とプログラムを保存し、新着の取得は起動後に継続する。端末やブラウザに応じて初回案内を切り替える。
