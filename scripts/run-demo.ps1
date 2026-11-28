# Starts the demo (scripted interviewer, no accounts or keys):
# backend in a second window, then the local preview at http://localhost:5173
$root = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $root "backend"
Start-Process powershell -WorkingDirectory $backend -ArgumentList "-NoExit", "-Command", "uv run python scripts/dev_demo.py"
Push-Location (Join-Path $root "web")
try {
    npm run demo
} finally {
    Pop-Location
}
