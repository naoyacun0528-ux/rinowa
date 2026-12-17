#!/usr/bin/env bash
#
# 紹介サイトを rinowa.net/intro/ に置く。  tools/publish.sh
#
# 触るのは intro/ の中だけ。sigil/ yosegi/ app/ やルートの index.html には触れない。
# アプリの配備（web/deploy.ps1）が管理するのは app/・update/・api/・ルートの .htaccess だけなので、
# このフォルダはそれとぶつからない。

set -euo pipefail

SITE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# 接続先はアプリの配備と同じ tools/deploy.local.json（git に入らない）から読む。
cfg() {
    (cd "$SITE/../.." && node -e 'const c=JSON.parse(require("fs").readFileSync("tools/deploy.local.json","utf8").replace(/^﻿/,""));process.stdout.write(String(c[process.argv[1]]))' "$1")
}
KEY="$(cfg keyPath)"
HOST="$(cfg host)"
PORT="$(cfg port)"
DEST="$(cfg publicRoot)/intro"
URL="https://rinowa.net/intro/"

quiet() { grep -vE "WARNING: connection|store now|may need to be upgraded" || true; }
ssh_() { ssh -i "$KEY" -p "$PORT" -o BatchMode=yes -o ConnectTimeout=15 "$HOST" "$@" 2>&1 | quiet; }
put() { (cd "$SITE" && scp -q -i "$KEY" -P "$PORT" -o BatchMode=yes "$1" "$HOST:$DEST/$2" 2>&1 | quiet); }

# ページが参照するファイルだけを送る（shots/ tools/ README などは送らない）
FILES=$(grep -oE '(src|href|poster)="(img|css|js)/[^"]+"' "$SITE/index.html" | sed -E 's/.*="//; s/"$//' | sort -u)
for f in $FILES; do [ -f "$SITE/$f" ] || { echo "足りないファイル: $f" >&2; exit 1; }; done
EXTRA="img/og.jpg img/live-rich.webp"   # HTML の属性には出ないが、共有・JS が使う
for f in $EXTRA; do [ -f "$SITE/$f" ] || { echo "足りないファイル: $f" >&2; exit 1; }; done

ssh_ "mkdir -p $DEST/css $DEST/js $DEST/img"
# 配信側が css・js の古い写しをしばらく持つので、中身から作った版番号を付けて送る
V=$(cat "$SITE/css/style.css" "$SITE/js/main.js" | sha256sum | cut -c1-10)
TMP="$(mktemp)"
sed -E "s#href=\"css/style.css\"#href=\"css/style.css?v=$V\"#; s#src=\"js/main.js\"#src=\"js/main.js?v=$V\"#" "$SITE/index.html" > "$TMP"
scp -q -i "$KEY" -P "$PORT" -o BatchMode=yes "$TMP" "$HOST:$DEST/index.html" 2>&1 | quiet
rm -f "$TMP"
put htaccess .htaccess
for f in $FILES $EXTRA; do put "$f" "$f"; done
ssh_ "chmod 755 $DEST $DEST/css $DEST/js $DEST/img; chmod 644 $DEST/index.html $DEST/.htaccess $DEST/css/* $DEST/js/* $DEST/img/*"

echo "公開: $URL"
for p in index.html css/style.css js/main.js; do
  printf "  %-14s " "$p"; curl -s -o /dev/null -w "http %{http_code}\n" "$URL$([ "$p" = index.html ] || echo "$p")"
done
