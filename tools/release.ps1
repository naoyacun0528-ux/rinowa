<#
    outputs\<version>\ に成果物一式を作る。

    出るもの:
      rinowa-<version>-debug.apk
      rinowa-<version>-release.apk
      rinowa-<version>-source.zip
    リリースノート（RELEASE-<version>.md）は隣に手で書く。

    どこからでも (PowerShell 7):
      pwsh -File D:\dev\rinowa\echo\tools\release.ps1

    版は Android / Web のビルド設定から読む。
    -SourceScope Web / iOS / All は各専用書庫 / 全部入りを作る。
    梱包範囲は source-scopes.json、説明は docs/SOURCE_PACKAGES.md。
#>

param(
    # ソース書庫だけを作る。
    #
    # 過去に壊れたのは箱詰めの部分（デバッグログと、会話の断片がファイル名になった
    # 空ファイル2つが zip に入って出た）。その確認に Gradle のフルビルドを払わせない。
    # 10分かかる確認は、誰もやらない確認になる。
    [switch]$SourceOnly,
    [switch]$WebSourceOnly,
    [ValidateSet('Android', 'Web', 'iOS', 'All')]
    [string]$SourceScope = 'Android',
    # 同日の試作/全部入りを書き換えず、別の確認済み成果物として残す。
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')]
    [string]$ArtifactTag,
    # 作るだけで、配らず push もしない。
    [switch]$NoPublish
)

$ErrorActionPreference = 'Stop'

# Android を普通に作ったら、そのまま配って GitHub まで出す（作った版がすぐ届く運用）。
$shipping = -not ($NoPublish -or $SourceOnly -or $WebSourceOnly -or $ArtifactTag -or $SourceScope -ne 'Android')

$repo = Split-Path -Parent $PSScriptRoot
$android = Join-Path $repo 'android'
$gradleFile = Join-Path $android 'app\build.gradle.kts'

$env:JAVA_HOME = 'C:\Program Files\Microsoft\jdk-25.0.4.7-hotspot'
$env:ANDROID_HOME = 'C:\Android\Sdk'

# ---- 版 --------------------------------------------------------------------
$match = Select-String -Path $gradleFile -Pattern 'versionName\s*=\s*"([^"]+)"'
if (-not $match) { throw "versionName not found in $gradleFile" }
$version = $match.Matches[0].Groups[1].Value
if ($version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+$') { throw 'Invalid Android version' }
$androidVersion = $version
if ($WebSourceOnly) {
    $SourceScope = 'Web'
}
if ($SourceScope -ne 'Android') {
    $SourceOnly = $true
}
if ($SourceScope -in @('Web', 'All')) {
    $webVersion = (Get-Content (Join-Path $repo 'web/package.json') -Raw | ConvertFrom-Json).version
    if ($webVersion -notmatch '^[0-9]+\.[0-9]+\.[0-9]+$') { throw 'Invalid web version' }
}
if ($SourceScope -eq 'Web') {
    $version = "web-$webVersion"
} elseif ($SourceScope -eq 'iOS') {
    $version = 'ios-' + (Get-Date -Format 'yyyy-MM-dd')
} elseif ($SourceScope -eq 'All') {
    $version = 'all-' + (Get-Date -Format 'yyyy-MM-dd')
}
if ($ArtifactTag) { $version += '-' + $ArtifactTag }
Write-Host "version: $version"

$outDir = Join-Path $repo "outputs\$version"

# 配るときはノートが要る。10分ビルドしたあとで気づかないよう、先に見る。
if ($shipping -and -not (Test-Path (Join-Path $outDir "RELEASE-$version.md"))) {
    throw "write outputs\$version\RELEASE-$version.md first (or pass -NoPublish)"
}

# ---- docs freshness ---------------------------------------------------------
# Docs that describe the current state must carry the current version (tools/check-docs.mjs).
# ASCII only here, see the note below about Windows PowerShell 5.1.
& node (Join-Path $repo "tools\check-docs.mjs")
if ($LASTEXITCODE -ne 0) { throw "docs are out of date: re-read the docs listed above, then fix their docs-current marker" }

# ---- STATE.md ---------------------------------------------------------------
# 版は1箇所にあり、そこから写す。
#
# 以前は docs/STATE.md に手で書いていて、ずれた。「現在 0.10.0」と「0.12.4 公開済み」と
# 「通話履歴は 0.14.0 で完了」が同じファイルに並び、実際のビルドは 0.17.1 だった。
# あのファイルは、あとから引き継ぐ人が現在地を知るためにある。そこの版が違うのは、
# ファイルが無いより悪い（自信たっぷりに間違っている）。
$stateFile = Join-Path $repo "docs\STATE.md"
if ($SourceScope -eq 'Android' -and (Test-Path $stateFile)) {
    # ここは ASCII だけ。意図的。
    #
    # Windows PowerShell 5.1 は BOM の無い .ps1 をシステムのコードページとして読むので、
    # ここに日本語を書くと文字化けしたまま文書に書き込まれる。前後の言葉は STATE.md 側に
    # あって安全で、ここから来るのは版と日付だけ。
    $stamped = "**$version - " + (Get-Date -Format "yyyy-MM-dd") + "**"
    $state = Get-Content $stateFile -Raw -Encoding UTF8
    $pattern = "(?s)(<!-- stamp:version -->).*?(<!-- /stamp:version -->)"
    if ($state -notmatch $pattern) { throw "docs/STATE.md has no stamp:version block" }
    $replacement = '$1' + "`n" + $stamped + "`n" + '$2'
    $state = [regex]::Replace($state, $pattern, $replacement)
    # BOM 無しで書く。Set-Content -Encoding UTF8 は 5.1 では BOM を付け、Markdown の
    # BOM は最初の見出しの頭に余計な文字として出る。
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($stateFile, $state, $utf8)
    Write-Host "stamped : docs/STATE.md -> $version"
}
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

if ($SourceOnly) {
    Write-Host 'skipping the build (-SourceOnly)'
} else {

# ---- ビルド（端末は要らない）-------------------------------------------------
Write-Host 'building...'
# Gradle と Kotlin のデーモンを残さない。
# Windows では、残ったデーモンがこのスクリプトを呼んだ側の出力の口を受け継いで握り続け、
# スクリプトが終わっても、呼んだ側には「実行中」のままに見える（デーモンが消えるまで何時間でも）。
$gradleFlags = @('--console=plain', '--no-daemon', '-Pkotlin.compiler.execution.strategy=in-process')
if ($shipping) {
    & (Join-Path $android 'gradlew.bat') -p $android testDebugUnitTest @gradleFlags 2>&1 | Tee-Object -FilePath (Join-Path $outDir "build-test.log")
    if ($LASTEXITCODE -ne 0) { throw "unit tests failed ($LASTEXITCODE): nothing was published" }
}
& (Join-Path $android 'gradlew.bat') -p $android assembleDebug @gradleFlags 2>&1 | Tee-Object -FilePath (Join-Path $outDir "build-debug.log")
if ($LASTEXITCODE -ne 0) { throw "gradle assembleDebug failed ($LASTEXITCODE)" }

# ABI 分割が debug 側にも効くので app-debug.apk はもう出ない。
# 手元の3機種はすべて arm64。
$apk = Join-Path $android 'app\build\outputs\apk\debug\app-arm64-v8a-debug.apk'
if (-not (Test-Path $apk)) { throw "APK not found at $apk" }
$apkOut = Join-Path $outDir "rinowa-$version-debug.apk"
Copy-Item $apk $apkOut -Force
Write-Host "debug  : $apkOut  ($([math]::Round((Get-Item $apkOut).Length / 1MB, 2)) MB)"

# release ビルドは、本当に成功できるときだけ。2つ揃っている必要がある。署名鍵
# （無いと未署名でインストールできない）と、release の applicationId が Firebase に
# 登録されていること（無いと Google Services プラグインがビルドごと落とす）。
$hasKeystore = Test-Path (Join-Path $android 'keystore.properties')
$hasReleaseFirebase = (Test-Path (Join-Path $android 'app\src\release\google-services.json')) -or
                      (Test-Path (Join-Path $android 'app\google-services.json'))

if (-not $hasReleaseFirebase) {
    Write-Host 'release: skipped -- net.rinowa.app is not registered in Firebase yet.'
    Write-Host '         Add it in the console, download google-services.json again, and'
    Write-Host '         place it at android/app/google-services.json (it covers both variants).'
}

if ($hasKeystore -and $hasReleaseFirebase) {
    & (Join-Path $android 'gradlew.bat') -p $android assembleRelease @gradleFlags 2>&1 | Tee-Object -FilePath (Join-Path $outDir "build-release.log")
    if ($LASTEXITCODE -ne 0) { throw "gradle assembleRelease failed ($LASTEXITCODE)" }

    # ABI ごとに分かれている。配るのは arm64 版。
    #
    # universal APK は4アーキテクチャぶんのネイティブを全部抱えており、E2EE を入れた
    # 時点で 120 MB になった。URL で配る以上それを落とすのは実際の利用者なので、
    # 端末が使う1つぶんだけを配る。universal は「何にでも入る版」として outputs に
    # 残すが、latest には出さない。
    $relDir = Join-Path $android 'app\build\outputs\apk\release'
    $rel = Join-Path $relDir 'app-arm64-v8a-release.apk'
    if (-not (Test-Path $rel)) { throw "release APK not found at $rel" }
    $relOut = Join-Path $outDir "rinowa-$version-release.apk"
    Copy-Item $rel $relOut -Force
    $buildTools = Get-ChildItem -LiteralPath (Join-Path $env:ANDROID_HOME 'build-tools') -Directory |
        Sort-Object { [version]($_.Name -replace '-.*$', '') } -Descending | Select-Object -First 1
    $signer = Join-Path $buildTools.FullName 'apksigner.bat'
    # apksigner は Java の警告を標準エラーに出す。Windows PowerShell 5.1 は、それを 2>&1 で受けると、
    # 成功していても（$ErrorActionPreference = 'Stop' のもとでは）例外にしてしまう。判定は終了コードで行う。
    $previousPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $signer verify --verbose --print-certs $relOut 2>&1 | Tee-Object -FilePath (Join-Path $outDir 'signature-verification.txt')
    $signatureExit = $LASTEXITCODE
    $ErrorActionPreference = $previousPreference
    if ($signatureExit -ne 0) { throw 'Release APK signature verification failed' }
    $mapping = Join-Path $android 'app/build/outputs/mapping/release/mapping.txt'
    if (-not (Test-Path -LiteralPath $mapping)) { throw 'Release obfuscation mapping is missing' }
    Copy-Item -LiteralPath $mapping -Destination (Join-Path $outDir 'mapping.txt') -Force

    Write-Host "release: $relOut  ($([math]::Round((Get-Item $relOut).Length / 1MB, 2)) MB)  [arm64-v8a]"

    $uni = Join-Path $relDir 'app-universal-release.apk'
    if (Test-Path $uni) {
        $uniOut = Join-Path $outDir "rinowa-$version-release-universal.apk"
        Copy-Item $uni $uniOut -Force
        Write-Host "universal: $uniOut  ($([math]::Round((Get-Item $uniOut).Length / 1MB, 2)) MB)"
    }
} elseif (-not $hasKeystore) {
    Write-Host 'release: skipped (no keystore.properties on this machine)'
}

}

# ---- ソース zip -------------------------------------------------------------
# 先に一時ディレクトリへ並べる。書庫にビルド出力も git の履歴も、この機械固有のものも
# 入れないため。
$staging = Join-Path $env:TEMP "rinowa-src-$version"
$staging = [System.IO.Path]::GetFullPath($staging)
$stagingRoot = [System.IO.Path]::GetFullPath($env:TEMP).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
if (-not $staging.StartsWith($stagingRoot, [System.StringComparison]::OrdinalIgnoreCase) -or
    [System.IO.Path]::GetFileName($staging) -ne "rinowa-src-$version") {
    throw 'Source staging directory is outside the temporary workspace'
}
if (Test-Path $staging) { Remove-Item $staging -Recurse -Force }
New-Item -ItemType Directory -Force -Path $staging | Out-Null

# ファイルの一覧はディスクを歩いて作らず、git から取る。
#
# 以前は木全体を歩いて、一覧に書いたものを除いていた。除外の一覧は、誰かが思い付いた
# ファイルしか知らない。会話の断片が*名前*になった空ファイル2つと、108KB の
# firestore-debug.log がそうやって zip に入った。ログは .gitignore に入っていたのに
# 意味が無かった。箱詰めの手順が一度もそれを見ていなかったから。
#
# 'git ls-files --cached --others --exclude-standard' は .gitignore が言う view そのもの
# （追跡しているもの全部＋無視されていない未追跡）。新しい種類のごみは ignore に1回
# 書けば書庫からも外れる。2箇所で覚えておく必要が無くなる。
#
# git は仮定せず探す。この企画を普段動かしているシェルには PATH にあり、PowerShell には
# 無い。そこで出る失敗（"'git' is not recognized"）は10分後、APK だけができて書庫が
# 無い状態で来る。
#
# パスは全部スラッシュ。PowerShell は受け付けるし、バックスラッシュをエスケープとして
# 扱うもので編集しても壊れない。
#
# git が別の場所にある機械は tools/local.ps1 でそう言う。あれはリポジトリにも書庫にも
# 入らない。1台にしか当てはまらないことは、配られるスクリプトではなくそちらに置く。
$local = Join-Path $PSScriptRoot 'local.ps1'
if (Test-Path $local) { . $local }

$git = $env:RINOWA_GIT
if (-not $git -or -not (Test-Path $git)) {
    $git = (Get-Command git -ErrorAction SilentlyContinue).Source
}
if (-not $git) {
    $candidates = @(
        'C:/Program Files/Git/cmd/git.exe',
        'C:/Program Files (x86)/Git/cmd/git.exe',
        (Join-Path $env:LOCALAPPDATA 'Programs/Git/cmd/git.exe')
    )
    $git = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $git) { throw "git not found; set \$env:RINOWA_GIT in tools/local.ps1. The archive is built from git's view of the tree, so there is nothing to build it from" }

Push-Location $repo
$listed = & $git -c core.quotepath=false ls-files --cached --others --exclude-standard
$listExit = $LASTEXITCODE
Pop-Location
if ($listExit -ne 0) { throw "git ls-files failed; refusing to build an archive by guessing" }

# これに当たるものは、この機械を出る zip に絶対入れない。
# 書庫を作ったあとにもう一度確認する（下の防護を参照）。
$secretPattern = '(^|[\\/])(keystore\.properties|local\.properties|google-services\.json|GoogleService-Info\.plist|service[-_]account[^\\/]*\.json|drive-oauth\.json|turn_cloudflare\.php|turn_secret\.php|deploy\.local\.json|deploy\.json|local\.ps1|\.env(?:\..*)?)$|\.(?:jks|keystore|pem|p12|pfx|key)$'

# ただのパスに見えない名前は、そもそもファイルとして意図されていない名前。
#
# すべての発端になった失敗への防護。シェルの打ち間違いで文がファイル名になり、中身は
# 空で、誰も気付かず、その文が出荷される。**問題は中身が空なことではなく、名前が漏れること。**
#
# 「駄目なもの」ではなく「許すもの」で書く。面白い事故は、誰も予想しなかったものだから。
# この企画のパスは ASCII の英数字・ドット・ハイフン・アンダースコア・区切りだけ。
# それ以外は、一緒に運ばれるのではなくリリースを止める。非 ASCII のファイル名を
# 正当に足す日が来たら、意識して書き換えるのがこの行。
$allowedName = "^[A-Za-z0-9._/-]+$"

$junk = $listed | Where-Object { $_ -notlike 'outputs/*' -and $_ -notmatch $allowedName }
if ($junk) {
    throw "refusing to package, these names do not look like source files: " + ($junk -join " | ")
}

# リポジトリには置くが、他人へ渡す書庫には入れないファイル。
#
# ここに名前を書かず一覧から読む。このスクリプト自身が書庫に入るので、除外する
# ファイルの名前をここに書けば、結局その名前を持ち出すことになる。
$excludeList = Join-Path $repo 'tools\archive-exclude.txt'
$archiveExcluded = @('tools/archive-exclude.txt')
if (Test-Path $excludeList) {
    $archiveExcluded += Get-Content $excludeList |
        ForEach-Object { $_.Trim() } |
        Where-Object { $_ -and -not $_.StartsWith('#') }
}

$copied = 0
$scopesFile = Join-Path $PSScriptRoot 'source-scopes.json'
if (-not (Test-Path -LiteralPath $scopesFile)) { throw 'Missing source-scopes.json' }
$scopes = Get-Content -LiteralPath $scopesFile -Raw | ConvertFrom-Json
if ($SourceScope -ne 'All') {
    $scopeDefinition = $scopes.$SourceScope
    $scopeFiles = @($scopes.commonFiles) + @($scopeDefinition.files)
    $scopeRoots = @($scopeDefinition.roots)
    foreach ($required in $scopeFiles) {
        if ($listed -notcontains $required -or -not (Test-Path -LiteralPath (Join-Path $repo $required) -PathType Leaf)) {
            throw "Required $SourceScope source file missing from Git view: $required"
        }
    }
}
foreach ($relative in $listed) {
    if ($relative -match $secretPattern) { continue }
    # outputs\ には、このスクリプトが書いた過去のリリースが入っている。その下の
    # どれもソース書庫に入るものではない。ましてや再帰的には。
    if ($relative -like 'outputs/*') { continue }

    if ($archiveExcluded -contains $relative) { continue }
    if ($SourceScope -ne 'All') {
        $included = $scopeFiles -contains $relative
        foreach ($prefix in $scopeRoots) {
            if ($relative.StartsWith($prefix, [System.StringComparison]::Ordinal)) { $included = $true; break }
        }
        if (-not $included) { continue }
    }

    $sourceFile = Join-Path $repo ($relative -replace '/', '\')
    if (-not (Test-Path $sourceFile)) { continue }
    $target = Join-Path $staging ($relative -replace '/', '\')
    New-Item -ItemType Directory -Force -Path (Split-Path $target -Parent) | Out-Null
    Copy-Item $sourceFile $target -Force
    $copied++
}

$manifest = [ordered]@{
    scope = $SourceScope
    created = Get-Date -Format 'yyyy-MM-dd'
    androidVersion = if ($SourceScope -in @('Android', 'All')) { $androidVersion } else { $null }
    webVersion = if ($SourceScope -in @('Web', 'All')) { $webVersion } else { $null }
    iosStatus = if ($SourceScope -in @('iOS', 'All')) { 'native prototype, not released' } else { $null }
    sourceFiles = $copied
    sharedBackend = if ($SourceScope -in @('Web', 'All')) { 'server/ and Firestore rules included' } else { 'use the Web or All package for backend deployment' }
}
$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $staging 'SOURCE-PACKAGE.json'), ($manifest | ConvertTo-Json -Depth 4), $utf8)
if ($SourceScope -ne 'All') {
    $instructions = switch ($SourceScope) {
        'Android' { 'Android client and Gradle modules are in android/. Build: cd android; ./gradlew :app:assembleDebug :app:testDebugUnitTest. Shared test vectors remain at research/vectors/ and research/wire/. Firebase configuration and production signing keys are not included.' }
        'Web' { 'Browser/PWA client is in web/. Build: cd web; npm ci; npm run build. Shared PHP backend is in server/, with Firestore rules and rules-tests/ at the root. Private server credentials and browser build dependencies are not included.' }
        'iOS' { 'Native SwiftUI prototype is in ios/App/. The Swift core is in ios/RinowaCore/. Test: cd ios/RinowaCore; swift test. Generate the Xcode project with xcodegen from ios/App/project.yml on macOS. Shared test vectors remain at research/vectors/. Service integration and signed iOS distribution are not complete.' }
    }
    $readme = "# Rinowa $SourceScope source`n`nStart with [Rinowa overview](docs/RINOWA_OVERVIEW.md) for the whole product, architecture, current status and remaining work. CURRENT_STATUS.md, ROADMAP.md, STATE.md and MODULES.md are shared across all packages.`n`n$instructions`n`nThis package contains only this platform implementation, shared product documents, specifications and required fixtures. Other platform source code is in the All package. Detailed cross-platform document links may refer to files provided only in the All package.`n`nSee SOURCE-PACKAGE.json and docs/SOURCE_PACKAGES.md for package boundaries.`n"
    [System.IO.File]::WriteAllText((Join-Path $staging 'README.md'), $readme, $utf8)
}
Write-Host "source : $SourceScope / $copied repository files"

$zipOut = Join-Path $outDir "rinowa-$version-source.zip"
if (Test-Path $zipOut) { Remove-Item $zipOut -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
# Include dotfiles and CI workflows too; only the explicit filters choose package contents.
[System.IO.Compression.ZipFile]::CreateFromDirectory($staging, $zipOut, [System.IO.Compression.CompressionLevel]::Optimal, $false)
Remove-Item $staging -Recurse -Force

# 最後の砦。上の除外一覧は、誰かが更新を覚えていないと効かない濾し器。こちらは
# 出来上がった書庫のほうを検査するので、新しく足された秘密がそのまま通り抜けない。
# 漏れた署名パスワードは共有を取り消せないので、報告ではなく書庫を破棄する。
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [System.IO.Compression.ZipFile]::OpenRead($zipOut)
$leaked = $archive.Entries | Where-Object { $_.FullName -match $secretPattern } |
    Select-Object -ExpandProperty FullName
$archive.Dispose()
if ($leaked) {
    Remove-Item $zipOut -Force
    throw "secrets found in the source archive, archive destroyed: $($leaked -join ', ')"
}

Write-Host "source : $zipOut  ($([math]::Round((Get-Item $zipOut).Length / 1KB, 0)) KB)  [secret scan clean]"

Write-Host ''
Write-Host "done -> $outDir"
Get-ChildItem $outDir | Select-Object Name, @{n = 'Size'; e = { '{0:N0} KB' -f ($_.Length / 1KB) } }

# ---- 配って、GitHub に出す ---------------------------------------------------
if ($shipping) {
    $bash = Join-Path (Split-Path -Parent (Split-Path -Parent $git)) 'bin/bash.exe'
    if (-not (Test-Path $bash)) { throw "bash not found at $bash" }
    & $bash ((Join-Path $PSScriptRoot 'publish.sh') -replace '\\', '/') $version
    if ($LASTEXITCODE -ne 0) { throw "publish failed ($LASTEXITCODE)" }
    & (Join-Path $PSScriptRoot 'save.ps1') -Message "release: Android $version"
}
