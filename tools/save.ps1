<#
    Commit everything and push to origin/main, after scanning what is about to leave.
    release.ps1 and web/deploy.ps1 call this as their last step. By hand:

      pwsh -File tools\save.ps1 -Message "fix: something"

    The repository is public, so a push is a publication. A hit stops before the commit
    and prints the file and the kind of hit, never the value.

    ASCII only: Windows PowerShell 5.1 misreads a .ps1 without a BOM.
#>
param([Parameter(Mandatory)][string]$Message)

$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot

function Invoke-Git {
    & git -C $repo -c core.quotepath=false @args
    if ($LASTEXITCODE -ne 0) { throw "git $($args[0]) failed ($LASTEXITCODE)" }
}

$branch = Invoke-Git branch --show-current
if ($branch -ne 'main') { throw "on '$branch', not main: nothing was committed" }

Invoke-Git add -A

$secretName = '(^|/)(keystore\.properties|local\.properties|google-services\.json|GoogleService-Info\.plist|service[-_]account[^/]*\.json|drive-oauth\.json|turn_cloudflare\.php|turn_secret\.php|deploy\.local\.json|deploy\.json|local\.ps1)$|\.(jks|keystore|pem|p12|pfx|key)$'
$secretText = [ordered]@{
    'private key'     = 'BEGIN [A-Z ]*PRIVATE KEY'
    'service account' = '"private_key"\s*:'
    'GitHub token'    = 'gh[opsu]_[A-Za-z0-9]{30}'
    'personal mail'   = '[A-Za-z0-9._%+-]+@gmail\.com'
    'server login'    = '[a-z0-9_-]+@v[0-9]+\.coreserver\.jp'
}

$hits = @()
foreach ($name in @(Invoke-Git diff --cached --name-only --diff-filter=ACMR)) {
    if ($name -match $secretName) { $hits += "$name (file name)" }
}
$file = ''
foreach ($line in @(Invoke-Git diff --cached -U0 --no-color --diff-filter=ACMR -- . ':(exclude)tools/save.ps1')) {
    if ($line.StartsWith('+++ ')) { $file = $line.Substring(4) -replace '^b/', ''; continue }
    if (-not $line.StartsWith('+')) { continue }
    foreach ($kind in $secretText.Keys) {
        if ($line -cmatch $secretText[$kind]) { $hits += "$file ($kind)" }
    }
}
if ($hits) {
    Invoke-Git reset -q
    throw "not pushing, this would become public:`n  " + (($hits | Sort-Object -Unique) -join "`n  ")
}

& git -C $repo diff --cached --quiet
if ($LASTEXITCODE -ne 0) { Invoke-Git commit -q -m $Message }
Invoke-Git push -q origin main
Write-Host ("saved -> " + (Invoke-Git log -1 --format='%h %s'))
