[CmdletBinding()]
param(
    [Parameter(Position=0)]
    [ValidateSet('pi', 'opencode', 'both')]
    [string]$Target
)

$ErrorActionPreference = 'Stop'
if (-not $Target) { throw 'Usage: .\install.ps1 pi|opencode|both' }

# Run the native CLI executables outside the caller's project.
$temp = Join-Path ([IO.Path]::GetTempPath()) ("context-router-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $temp | Out-Null
Push-Location -LiteralPath $temp
try {
    if ($Target -ne 'opencode') { $pi = (Get-Command pi -CommandType Application | Select-Object -First 1).Source }
    if ($Target -ne 'pi') { $opencode = (Get-Command opencode -CommandType Application | Select-Object -First 1).Source }

    if ($Target -ne 'opencode') {
        $null | & $pi install 'git:github.com/pscyk/context-router'
        if ($LASTEXITCODE -ne 0) { throw "Pi installation failed (exit $LASTEXITCODE)." }
    }
    if ($Target -ne 'pi') {
        $null | & $opencode plugin add 'github:pscyk/context-router#main'
        if ($LASTEXITCODE -ne 0) { throw "OpenCode installation failed (exit $LASTEXITCODE)." }
    }
    Write-Output 'Context Router installed. Open your agent and run /router status.'
} finally {
    Pop-Location
    Remove-Item -LiteralPath $temp -Recurse -Force
}
