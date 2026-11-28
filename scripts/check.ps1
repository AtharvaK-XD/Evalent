# Local "CI": lint, format check, tests and type-check. Run from anywhere:
#   powershell -ExecutionPolicy Bypass -File scripts\check.ps1
$root = Split-Path -Parent $PSScriptRoot
$failed = @()

function Invoke-Step($name, $folder, [scriptblock]$command) {
    Write-Host "`n== $name ==" -ForegroundColor Cyan
    Push-Location (Join-Path $root $folder)
    try {
        & $command
        if ($LASTEXITCODE -ne 0) { $script:failed += $name }
    } finally {
        Pop-Location
    }
}

Invoke-Step "Lint" "backend" { uv run ruff check . }
Invoke-Step "Format" "backend" { uv run ruff format --check . }
Invoke-Step "Backend tests" "backend" { uv run pytest -q }
Invoke-Step "Frontend types" "web" { npm run --silent typecheck }
Invoke-Step "Frontend tests" "web" { npm run --silent test }

if ($failed.Count -gt 0) {
    Write-Host "`nFailed: $($failed -join ', ')" -ForegroundColor Red
    exit 1
}
Write-Host "`nAll checks passed." -ForegroundColor Green
