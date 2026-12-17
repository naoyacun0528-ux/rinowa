param(
    [string]$ConfigPath = (Join-Path $PSScriptRoot '../tools/deploy.local.json'),
    [switch]$SkipBuild,
    [switch]$IncludeBackend,
    [switch]$PrepareOnly,
    [string]$RollbackRevision
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path -LiteralPath $ConfigPath)) { throw 'Create tools/deploy.local.json from tools/deploy.example.json' }
$config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
if ($config.host -notmatch '^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$' -or $config.port -lt 1 -or $config.port -gt 65535) { throw 'Invalid SSH destination' }
foreach ($path in @($config.publicRoot, $config.privateRoot, $config.php)) {
    if ($path -notmatch '^/[A-Za-z0-9_./-]+$' -or $path.Contains('..')) { throw 'Invalid remote path' }
}
if ($config.publicUrl -notmatch '^https://[^/]+/app/$') { throw 'Invalid public application URL' }
$connection = $config.host
$key = $config.keyPath
$port = $config.port
$privateRoot = $config.privateRoot
$php = $config.php
function Remote([string]$command) {
    & ssh -i $key -p $port -o BatchMode=yes $connection $command
    if ($LASTEXITCODE -ne 0) { throw 'Remote deployment step failed' }
}
if ($RollbackRevision) {
    if ($RollbackRevision -notmatch '^[a-f0-9]{20}$') { throw 'Invalid rollback revision' }
    Remote "$php $privateRoot/web-deploy.php rollback $privateRoot/$RollbackRevision"
    return
}
Push-Location $PSScriptRoot
$localStage = $null
$stageChecked = $false
try {
    if (-not $SkipBuild) {
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw 'Web build failed' }
    }
    $release = Get-Content -LiteralPath dist/update/release.json -Raw | ConvertFrom-Json
    if ($release.version -notmatch '^\d+\.\d+\.\d+$' -or $release.revision -notmatch '^[a-f0-9]{20}$') { throw 'Invalid release metadata' }
    $revision = $release.revision
    $stage = "$privateRoot/$revision"
    $localStage = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) "rinowa-deploy-$revision"))
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    if (-not $localStage.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($localStage) -ne "rinowa-deploy-$revision") { throw 'Invalid temporary workspace' }
    $stageChecked = $true
    if (Test-Path -LiteralPath $localStage) { Remove-Item -LiteralPath $localStage -Recurse -Force }
    New-Item -ItemType Directory -Path $localStage | Out-Null
    $files = [Collections.Generic.List[object]]::new()
    function StageFile([string]$source, [string]$relative, [bool]$immutable, [int]$order) {
        $target = Join-Path $localStage ("content/" + $relative)
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
        Copy-Item -LiteralPath $source -Destination $target
        $files.Add([ordered]@{path=$relative;sha256=(Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant();size=(Get-Item -LiteralPath $target).Length;immutable=$immutable;order=$order})
    }
    $dist = (Resolve-Path -LiteralPath dist).Path
    foreach ($file in Get-ChildItem -LiteralPath $dist -File -Recurse -Force) {
        # Windows PowerShell 5.1 には GetRelativePath が無い。dist の下だけを列挙しているので、先頭を切れば足りる。
        $relative = $file.FullName.Substring($dist.Length).TrimStart('\', '/').Replace('\', '/')
        $destination = if ($relative.StartsWith('update/')) { $relative } else { 'app/' + $relative }
        $immutable = $relative -match '^(assets/|(?:shell|launch|worker)-[a-f0-9]{20}\.|update/files-[a-f0-9]{20}\.json$)'
        $order = if ($immutable) { 0 } elseif ($relative -in @('sw.js','index.html','update/release.php','update/release.json')) { 30 } else { 20 }
        StageFile $file.FullName $destination $immutable $order
    }
    # 管理者ページは /admin/ に置く。名前にハッシュの付く部品から先に、HTML は最後に。
    $admin = (Resolve-Path -LiteralPath dist-admin).Path
    foreach ($file in Get-ChildItem -LiteralPath $admin -File -Recurse -Force) {
        $relative = $file.FullName.Substring($admin.Length).TrimStart('\', '/').Replace('\', '/')
        $immutable = $relative.StartsWith('assets/')
        StageFile $file.FullName ('admin/' + $relative) $immutable $(if ($immutable) { 0 } else { 30 })
    }
    if ($IncludeBackend) {
        StageFile (Join-Path $repo 'server/.htaccess') '.htaccess' $false 5
        StageFile (Join-Path $repo 'server/api.htaccess') 'api/.htaccess' $false 5
        StageFile (Join-Path $repo 'server/firebase-public.json') 'api/firebase-public.json' $false 10
        foreach ($file in Get-ChildItem -LiteralPath (Join-Path $repo server) -Filter '*.php' -File) {
            if ($file.Name -match '^turn_' -or $file.Name -in @('download.php','publish-web-release.php')) { continue }
            StageFile $file.FullName ('api/' + $file.Name) $false $(if ($file.Name -eq 'push_auth.php') { 15 } else { 10 })
        }
    }
    $utf8 = [Text.UTF8Encoding]::new($false)
    $manifest = [ordered]@{version=$release.version;revision=$revision;files=@($files | Sort-Object order,path)}
    [IO.File]::WriteAllText((Join-Path $localStage manifest.json), ($manifest | ConvertTo-Json -Depth 5), $utf8)
    [IO.File]::WriteAllText((Join-Path $localStage deploy.json), ($config | Select-Object publicRoot,privateRoot | ConvertTo-Json), $utf8)
    $bundle = Join-Path $localStage bundle.tar.gz
    & tar -czf $bundle -C $localStage content manifest.json deploy.json
    if ($LASTEXITCODE -ne 0) { throw 'Cannot package deployment' }
    Remote "mkdir -p $stage && chmod 700 $privateRoot $stage"
    & scp -q -i $key -P $port -o BatchMode=yes $bundle ($connection + ":$stage/bundle.tar.gz")
    if ($LASTEXITCODE -ne 0) { throw 'Cannot upload deployment' }
    & scp -q -i $key -P $port -o BatchMode=yes (Join-Path $repo tools/DeployFiles.php) (Join-Path $repo tools/web-deploy.php) ($connection + ":$privateRoot/")
    if ($LASTEXITCODE -ne 0) { throw 'Cannot upload private deployment helper' }
    Remote "cd $stage && tar -xzf bundle.tar.gz && chmod 600 manifest.json deploy.json && $php $privateRoot/web-deploy.php prepare $stage"
    Write-Host "Prepared $($release.version), $revision. Private backup: $stage"
    if ($PrepareOnly) { return }
    Remote "$php $privateRoot/web-deploy.php apply $stage"
    & scp -q -i $key -P $port -o BatchMode=yes (Join-Path $repo server/publish-web-release.php) ($connection + ":$stage/publish-web-release.php")
    if ($LASTEXITCODE -ne 0) { throw 'Files installed; publisher upload failed. Rollback is available.' }
    Remote "RINOWA_PUBLIC_ROOT=$($config.publicRoot) $php $stage/publish-web-release.php $($release.version) $revision"
    Remote "$php $privateRoot/web-deploy.php announced $stage"
    Write-Host "Published $($config.publicUrl) (Web $($release.version))"
    & (Join-Path $repo 'tools/save.ps1') -Message "release: Web $($release.version)"
} finally {
    Pop-Location
    if ($stageChecked -and $localStage -and (Test-Path -LiteralPath $localStage)) { Remove-Item -LiteralPath $localStage -Recurse -Force }
}
