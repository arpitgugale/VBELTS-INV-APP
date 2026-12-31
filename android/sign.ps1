param(
    [Parameter(Mandatory)][string]$JavaHome,
    [Parameter(Mandatory)][string]$Signer,
    [Parameter(Mandatory)][string]$Unsigned,
    [Parameter(Mandatory)][string]$OutputFile
)

$ErrorActionPreference = 'Stop'
$keys = Join-Path $env:LOCALAPPDATA 'BeltStock-Build\android'
$store = Join-Path $keys 'release.p12'
$protected = Join-Path $keys 'password.dpapi'
$java = Join-Path $JavaHome 'bin\java.exe'

if (-not (Test-Path -LiteralPath $keys)) {
    New-Item -Path $keys -ItemType Directory | Out-Null
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    $bytes = New-Object byte[] 32
    try { $random.GetBytes($bytes) } finally { $random.Dispose() }
    $password = ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force
    [IO.File]::WriteAllText($protected, (ConvertFrom-SecureString $password))
    $create = $true
} else {
    if (-not (Test-Path -LiteralPath $store) -or -not (Test-Path -LiteralPath $protected)) {
        throw 'The local Android signing files are incomplete. Restore the original signing folder before building.'
    }
    $password = ConvertTo-SecureString ([IO.File]::ReadAllText($protected))
}

try {
    $env:BELTSTOCK_SIGNING_PASS = [PSCredential]::new('signer', $password).GetNetworkCredential().Password
    if ($create) {
        & (Join-Path $JavaHome 'bin\keytool.exe') -genkeypair -keystore $store -storetype PKCS12 `
            -alias beltstock -storepass:env BELTSTOCK_SIGNING_PASS -keyalg RSA -keysize 3072 `
            -validity 10000 -dname 'CN=BeltStock Android' -noprompt
        if ($LASTEXITCODE -ne 0) { throw 'Could not create the Android signing key.' }
    }
    & $java -jar $Signer sign --ks $store --ks-key-alias beltstock --ks-pass env:BELTSTOCK_SIGNING_PASS `
        --v4-signing-enabled false --out $OutputFile $Unsigned
    if ($LASTEXITCODE -ne 0) { throw 'APK signing failed.' }
} finally {
    Remove-Item Env:BELTSTOCK_SIGNING_PASS -ErrorAction SilentlyContinue
    $password.Dispose()
}
& $java -jar $Signer verify --verbose $OutputFile
if ($LASTEXITCODE -ne 0) { throw 'APK verification failed.' }
