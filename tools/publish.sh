#!/usr/bin/env bash
#
# APK を rinowa.net/download/ に置き、アプリ内更新の案内を差し替える。
#
#   tools/publish.sh 0.25.0
#
# 渡したリンクが変わらないように、版ごとの名前のほかに固定の名前でも置く:
#
#   https://rinowa.net/download/download.php?f=rinowa-latest-release.apk
#
# 公開するのは release ビルドだけ。debug は debug 鍵で署名され android:debuggable が付き、
# 端末を持っている人がデバッガで復号後のメッセージを読めてしまう。手元用に作るだけにする。
#
# 直リンクではなく download.php を通す理由は server/download.php を参照。
# ソース書庫は上げない。公開されていてリンクされていない成果物は、非公開ではないから。
#
# 接続先は web/deploy.ps1 と同じ tools/deploy.local.json から読む。

set -euo pipefail

VERSION="${1:-}"
if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "usage: tools/publish.sh <version>   e.g. tools/publish.sh 0.25.0" >&2
    exit 1
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."
LOCAL="outputs/$VERSION"
[ -d "$LOCAL" ] || { echo "no such build: $LOCAL" >&2; exit 1; }

cfg() {
    node -e 'const c=JSON.parse(require("fs").readFileSync("tools/deploy.local.json","utf8").replace(/^﻿/,""));process.stdout.write(String(c[process.argv[1]]))' "$1"
}
KEY="$(cfg keyPath)"
HOST="$(cfg host)"
PORT="$(cfg port)"
REMOTE="$(cfg publicRoot)/download"
SECRETS="rinowa-secrets"

SSH=(ssh -i "$KEY" -p "$PORT" -o BatchMode=yes "$HOST")
SCP=(scp -q -i "$KEY" -P "$PORT" -o BatchMode=yes)

echo "publishing $VERSION -> $HOST:$REMOTE"

# 案内は APK 自身から作る。パッケージ名か版が違えば、何も上げる前にここで止まる。
MANIFEST="$LOCAL/android-release.json"
node tools/android-release-manifest.mjs "$VERSION" "$MANIFEST"

# 古い版を作り直したときに、配っている版を巻き戻さない。
LIVE="$(curl -sf https://rinowa.net/api/android-update.php || true)"
node -e '
    const next = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).versionCode;
    const live = process.argv[2] ? JSON.parse(process.argv[2]).versionCode : 0;
    if (live > next) { console.error(`published versionCode is ${live}, refusing to go back to ${next}`); process.exit(1); }
' "$MANIFEST" "$LIVE"

"${SSH[@]}" "mkdir -p '$REMOTE' && chmod 755 '$REMOTE'"
"${SCP[@]}" server/download.php "$HOST:$REMOTE/download.php"
"${SCP[@]}" "$LOCAL/rinowa-$VERSION-release.apk" "$LOCAL/RELEASE-$VERSION.md" "$HOST:$REMOTE/"
"${SSH[@]}" "
    cd '$REMOTE' &&
    cp -f rinowa-$VERSION-release.apk rinowa-latest-release.apk &&
    cp -f RELEASE-$VERSION.md RELEASE-latest.md &&
    chmod 644 download.php rinowa-*-release.apk RELEASE-*.md
"

# 案内は APK を上げたあとで置く。案内が指す APK が、先に必ずある状態にする。
"${SCP[@]}" "$MANIFEST" "$HOST:$SECRETS/android-release.json.tmp"
"${SSH[@]}" "chmod 600 $SECRETS/android-release.json.tmp && mv -f $SECRETS/android-release.json.tmp $SECRETS/android-release.json"

BASE="https://rinowa.net/download/download.php?f="
echo
echo "  release ${BASE}rinowa-latest-release.apk"
echo "  notes   ${BASE}RELEASE-latest.md"
echo
curl -s -o /dev/null -w "  check: http %{http_code}\n" "${BASE}rinowa-latest-release.apk"
curl -s -o /dev/null -w "  update announcement: http %{http_code} (200 expected)\n" "https://rinowa.net/api/android-update.php"
curl -s -o /dev/null -w "  debug link: http %{http_code} (404 expected)\n" "${BASE}rinowa-latest-debug.apk"
