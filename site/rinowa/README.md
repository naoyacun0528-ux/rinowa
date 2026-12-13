# Rinowa 紹介サイト

Rinowa の紹介ページ（1枚）。広告として、良いところだけを短い言葉で見せる。
画面写真はすべて合成データ。実際の会話は映っていない。

## 見る

```
node tools/serve.mjs      # http://127.0.0.1:4321
```

`index.html` を直接ブラウザで開いても見られる。

## 中身

| | |
| --- | --- |
| `index.html` | ページ本体。文言はここだけ |
| `css/` `js/` | 見た目と動き |
| `img/` | 画面写真（WebP）、ロゴ、共有用画像 `og.jpg` |
| `shots/` | 画面写真の元（PNG）。配らない |
| `tools/shots.mjs` | 画面写真を撮る。本物の Web 版を手元の試験環境につなぎ、合成の会話を映す |
| `tools/record.mjs` | 本物の Web 版でメッセージが届く様子を録画し、`img/live.mp4` `live.webm` と静止画にする |
| `tools/studio.mjs` | 録画用の共通部品（合成アカウントの用意、暗号化した送信、アプリの起動） |
| `tools/og.mjs` | 共有用画像 `img/og.jpg` を撮る（元は `tools/og.html`） |
| `htaccess` | 配備先では `.htaccess` として置く。キャッシュの指示だけ |

## 画面写真・動画を撮り直す

1. リポジトリ直下で `npx firebase-tools emulators:start --only auth,firestore --project echo-cfe37`
2. `web` で `npm run dev -- --mode test --port 5173`
3. 写真は `node tools/shots.mjs` のあと、`shots/*.png` を `img/*.webp` へ変換。動画は `node tools/record.mjs`（約16秒・約350KB）

画像の中身を変えたら、ファイル名も変えること（同じ名前だと古いものが残る）。

## 公開先

`https://echo.nextlab.blog/rinowa-intro/`（2026-10-17 に新設）

- 更新は `tools/publish.sh`。`rinowa-intro/` の中だけを書き換え、`sigil/` `yosegi/` `rinowa/` とルートの `index.html` には触れない。
- アプリの配備（`web/deploy.ps1`）が管理するのは `rinowa/app`・`rinowa/update`・PHP・ルートの `.htaccess` だけ。このフォルダとはぶつからない。
- サーバーが HTML を自動で書き換える。確認した範囲では、画像の先読み指定（`preload`）が外されるだけで、動作に影響はない。
- 画像の中身を変えたら、ファイル名も変えること（`og.jpg` は共有先に長く残る）。

## 未了

- Android 版の入手リンクは載せていない。
- 「使ってみる」は `/rinowa/app/`（Web 版）へ向けてある。
- ルートの `index.html`（サーバー既定の仮ページ）と `/rinowa/`（旧 Yosegi への転送ページ）は、そのまま。
