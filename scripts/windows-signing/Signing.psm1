Set-StrictMode -Version Latest
# Modules do not inherit the caller's preference. Stop on any cmdlet error.
$ErrorActionPreference = 'Stop'

# Shared by Setup-Tools.ps1, Verify-Installer.ps1 and desktop/scripts/sign-windows.mjs.
function Get-SigningConfig {
    Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'signing.json') | ConvertFrom-Json -AsHashtable
}

function Get-TimestampOrganizations([hashtable]$Config) {
    $orgs = @($Config.timestamp | ForEach-Object { $_.issuerOrganizations })
    if ($orgs.Count -eq 0 -or @($orgs | Where-Object { [string]::IsNullOrWhiteSpace($_) }).Count) {
        throw 'signing.json needs issuer organizations for every timestamp server.'
    }
    , $orgs
}

# SignTool already validates the timestamp chain. Also require that the
# countersigning certificate was issued by a configured TSA operator. Binding the
# organization instead of one CA name survives routine TSA intermediate rotation.
function Test-TimestampIssuer(
    [Security.Cryptography.X509Certificates.X509Certificate2]$Certificate, [string[]]$Organizations) {
    if (!$Certificate) { return $false }
    $values = @($Certificate.IssuerName.EnumerateRelativeDistinguishedNames() |
        Where-Object { !$_.HasMultipleElements -and $_.GetSingleElementType().Value -eq '2.5.4.10' } |
        ForEach-Object { $_.GetSingleElementValue() })
    return $values.Count -eq 1 -and $Organizations -ccontains $values[0]
}

function Test-Sha256([string]$Path, [string]$Sha256) {
    (Test-Path -LiteralPath $Path -PathType Leaf) -and
        (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq $Sha256.ToUpperInvariant()
}

function Get-VerifiedFile([string]$Uri, [string]$Path, [string]$Sha256, [int]$RetryCount) {
    Remove-Item -LiteralPath $Path -Force -ErrorAction Ignore
    $parsed = $null
    if (![uri]::TryCreate("$Uri".Trim(), [UriKind]::Absolute, [ref]$parsed) -or $parsed.Scheme -notin 'http', 'https') {
        Write-Warning 'Skipping a download source that is not an absolute http(s) URL.'
        return $false
    }
    try {
        # A stalled source should fail over in seconds, not after the 100 s default.
        Invoke-WebRequest -Uri $parsed -OutFile $Path -MaximumRetryCount $RetryCount -RetryIntervalSec 5 -TimeoutSec 30
    } catch {
        Remove-Item -LiteralPath $Path -Force -ErrorAction Ignore
        Write-Warning "Download failed from $($parsed.Host): $($_.Exception.GetType().Name)"
        return $false
    }
    if (Test-Sha256 $Path $Sha256) { return $true }
    Remove-Item -LiteralPath $Path -Force -ErrorAction Ignore
    Write-Warning "Rejected $($parsed.Host) download: SHA-256 mismatch."
    return $false
}

# Returns the ssign executable from, in order: the verified CI cache, the pinned
# GitHub release, an optional mirror of the same ZIP, or a locked source
# build of the same commit from crates.io. Every source is checked against
# signing.json before anything from it runs.
function Install-Ssign {
    param(
        [Parameter(Mandatory)][hashtable]$Ssign,
        [Parameter(Mandatory)][string]$Tools,
        [Parameter(Mandatory)][string]$Archive,
        [string]$Mirror,
        [string]$Cargo = 'cargo',
        [int]$RetryCount = 3
    )
    New-Item -ItemType Directory -Force -Path $Tools, (Split-Path -Parent $Archive) | Out-Null
    $source = $null
    if (Test-Sha256 $Archive $Ssign.release.sha256) {
        $source = 'cache'
    } elseif (Get-VerifiedFile $Ssign.release.url $Archive $Ssign.release.sha256 $RetryCount) {
        $source = 'release'
    } elseif (![string]::IsNullOrWhiteSpace($Mirror) -and (Get-VerifiedFile $Mirror $Archive $Ssign.release.sha256 $RetryCount)) {
        $source = 'mirror'
    }
    if ($source) {
        Expand-Archive -LiteralPath $Archive -DestinationPath $Tools -Force
        return [pscustomobject]@{ Path = Join-Path $Tools 'ssign.exe'; Source = $source; CacheUpdated = $source -ne 'cache' }
    }

    Write-Warning "Building ssign $($Ssign.version) from the verified crates.io source."
    $crate = Join-Path $Tools 'ssign.crate'
    if (!(Get-VerifiedFile $Ssign.crate.url $crate $Ssign.crate.sha256 $RetryCount)) {
        throw 'Cannot obtain ssign: release, mirror and crates.io source all failed SHA-256 verification or download.'
    }
    $src = Join-Path $Tools 'src'
    New-Item -ItemType Directory -Force -Path $src | Out-Null
    tar -xzf $crate -C $src
    if ($LASTEXITCODE) { throw 'Cannot extract the ssign crate.' }
    $package = Join-Path $src "ssign-$($Ssign.version)"
    $vcs = Get-Content -Raw -LiteralPath (Join-Path $package '.cargo_vcs_info.json') | ConvertFrom-Json
    if ($vcs.git.sha1 -cne $Ssign.commit) { throw 'The ssign crate was not published from the pinned commit.' }
    $target = Join-Path $Tools 'target'
    & $Cargo build --release --locked --manifest-path (Join-Path $package 'Cargo.toml') --target-dir $target | Out-Host
    if ($LASTEXITCODE) { throw 'Cannot build ssign from source.' }
    $exe = Join-Path $Tools 'ssign.exe'
    Copy-Item -LiteralPath (Join-Path $target "release/ssign$(if ($IsWindows) { '.exe' })") -Destination $exe -Force
    [pscustomobject]@{ Path = $exe; Source = 'crate'; CacheUpdated = $false }
}

Export-ModuleMember -Function Get-SigningConfig, Get-TimestampOrganizations, Test-TimestampIssuer, Install-Ssign
