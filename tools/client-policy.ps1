param(
    [bool]$ShowHistorySyncNotice = $false,
    [bool]$AppleLogin = $false,
    [bool]$LineLogin = $false,
    [string]$KeyPath = (Join-Path $HOME '.ssh/nextlab_echo_ed25519')
)
$ErrorActionPreference = 'Stop'
$policy = @{ showHistorySyncNotice = $ShowHistorySyncNotice; appleLogin = $AppleLogin; lineLogin = $LineLogin } | ConvertTo-Json
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('rinowa-policy-' + [guid]::NewGuid().ToString() + '.json')
try {
    [IO.File]::WriteAllText($temporary, $policy, [Text.UTF8Encoding]::new($false))
    & scp -q -i $KeyPath -P 10022 -o BatchMode=yes $temporary 'nextlab@nextlab.xsrv.jp:/home/nextlab/echo-secrets/client-policy.json'
    if ($LASTEXITCODE -ne 0) { throw 'Policy upload failed' }
    & ssh -i $KeyPath -p 10022 -o BatchMode=yes nextlab@nextlab.xsrv.jp 'chmod 600 /home/nextlab/echo-secrets/client-policy.json'
    if ($LASTEXITCODE -ne 0) { throw 'Policy permission update failed' }
} finally { Remove-Item -LiteralPath $temporary -ErrorAction SilentlyContinue }
