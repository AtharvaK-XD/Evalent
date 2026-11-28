# Starts the real backend on http://localhost:8000 using the settings in .env.
$root = Split-Path -Parent $PSScriptRoot
Push-Location (Join-Path $root "backend")
try {
    uv run uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000 --reload
} finally {
    Pop-Location
}
