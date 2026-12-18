$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'Signing.psm1') -Force
# signing.json pins ssign by source commit and by the SHA-256 of the release ZIP
# and the crates.io source. SSIGN_ARCHIVE is restored from the Actions cache.
$pin = (Get-SigningConfig).ssign
if (![IO.Path]::IsPathRooted($env:SSIGN_ARCHIVE)) { throw 'SSIGN_ARCHIVE must be an absolute path.' }
$tools = Join-Path $env:RUNNER_TEMP 'opentv-signing-tools'
$install = Install-Ssign -Ssign $pin -Tools $tools -Archive $env:SSIGN_ARCHIVE -Mirror $env:SSIGN_MIRROR_URL
$ssign = $install.Path
$version = & $ssign --version
if ($LASTEXITCODE -ne 0 -or "$version" -notmatch "(^| )$([regex]::Escape($pin.version))$") { throw 'Cannot run ssign.' }
Write-Host "Using ssign $($pin.version) from $($install.Source)"
"cache=$($install.CacheUpdated.ToString().ToLowerInvariant())" >> $env:GITHUB_OUTPUT

$verifier = "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.0.26100.0\x64\signtool.exe"
if (!(Test-Path -LiteralPath $verifier -PathType Leaf)) { throw 'Windows SDK 10.0.26100.0 x64 SignTool not found.' }
$signature = Get-AuthenticodeSignature -LiteralPath $verifier
if ($signature.Status -ne 'Valid' -or
    $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Microsoft Corporation' -or
    $signature.SignerCertificate.GetNameInfo('SimpleName', $true) -notmatch '^Microsoft (Windows )?Code Signing PCA \d{4}$') {
    throw 'Windows SDK SignTool does not have a valid Microsoft signature.'
}

# ssign v0.1.12 always saves its bearer token. Protect the directory and
# all descendants before any credentials are available to the signing step.
$name = 'opentv-signing-' + [guid]::NewGuid().ToString('N')
$dir = New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP $name)
"session=$name" >> $env:GITHUB_OUTPUT
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
    $sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
Set-Acl -LiteralPath $dir.FullName -AclObject $acl
$actual = Get-Acl -LiteralPath $dir.FullName
$rules = $actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
if (!$actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid) {
    throw 'Failed to restrict the Certum session to the runner account.'
}
"ssign=$ssign" >> $env:GITHUB_OUTPUT
"signtool=$verifier" >> $env:GITHUB_OUTPUT
