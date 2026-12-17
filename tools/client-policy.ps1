param(
    [bool]$ShowHistorySyncNotice = $false,
    [bool]$AppleLogin = $false,
    [bool]$LineLogin = $false,
    [string]$ConfigPath = (Join-Path $PSScriptRoot 'deploy.local.json')
)
$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
$policy = @{ showHistorySyncNotice = $ShowHistorySyncNotice; appleLogin = $AppleLogin; lineLogin = $LineLogin } | ConvertTo-Json
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('rinowa-policy-' + [guid]::NewGuid().ToString() + '.json')
try {
    [IO.File]::WriteAllText($temporary, $policy, [Text.UTF8Encoding]::new($false))
    & scp -q -i $config.keyPath -P $config.port -o BatchMode=yes $temporary ($config.host + ':rinowa-secrets/client-policy.json')
    if ($LASTEXITCODE -ne 0) { throw 'Policy upload failed' }
    & ssh -i $config.keyPath -p $config.port -o BatchMode=yes $config.host 'chmod 600 rinowa-secrets/client-policy.json'
    if ($LASTEXITCODE -ne 0) { throw 'Policy permission update failed' }
} finally { Remove-Item -LiteralPath $temporary -ErrorAction SilentlyContinue }
