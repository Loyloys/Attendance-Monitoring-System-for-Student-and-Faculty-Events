$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$frontendDir = Join-Path $root "frontend"
$backendDir = Join-Path $root "backend"

$node = Get-Command node -ErrorAction SilentlyContinue
$npm = Get-Command npm -ErrorAction SilentlyContinue
if (-not $node -or -not $npm) {
    Write-Host "Node.js 20 or newer and npm were not found." -ForegroundColor Red
    Write-Host "Install Node.js, reopen VS Code, and run this task again." -ForegroundColor Yellow
    exit 1
}
$nodeMajor = [int]((node --version).TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 20) {
    Write-Host "Node.js 20 or newer is required; found $(node --version)." -ForegroundColor Red
    exit 1
}

$mongoReachable = Get-NetTCPConnection -State Listen -LocalPort 27017 -ErrorAction SilentlyContinue
if (-not $mongoReachable) {
    Write-Host "MongoDB is not listening on 127.0.0.1:27017." -ForegroundColor Red
    Write-Host "Start MongoDB, then run the launcher again." -ForegroundColor Yellow
    exit 1
}

function Test-ListeningPort([int]$Port) {
    return [bool](Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
}

function Test-ApiReady {
    try {
        $health = Invoke-RestMethod -Uri "http://127.0.0.1:8000/api/v1/health/" -TimeoutSec 2
        return $health.status -eq "ok"
    } catch {
        return $false
    }
}

function Test-FrontendReady {
    try {
        $response = Invoke-WebRequest -Uri "http://127.0.0.1:5173/login" -TimeoutSec 2 -UseBasicParsing
        return $response.StatusCode -eq 200
    } catch {
        return $false
    }
}

$envPath = Join-Path $backendDir ".env"
if (-not (Test-Path -LiteralPath $envPath)) {
    Write-Host "Creating backend/.env from the example..." -ForegroundColor Cyan
    Copy-Item (Join-Path $backendDir ".env.example") $envPath
    $secret = node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
    $content = (Get-Content $envPath -Raw) -replace 'SESSION_SECRET=.*', "SESSION_SECRET=$secret"
    [System.IO.File]::WriteAllText($envPath, $content, (New-Object System.Text.UTF8Encoding($false)))
}

foreach ($item in @(
    @{ Name = "backend"; Path = $backendDir },
    @{ Name = "frontend"; Path = $frontendDir }
)) {
    if (-not (Test-Path (Join-Path $item.Path "node_modules"))) {
        Write-Host "Installing $($item.Name) dependencies..." -ForegroundColor Cyan
        Push-Location $item.Path
        try { npm install } finally { Pop-Location }
    }
}

if (Test-ListeningPort 8000) {
    if (Test-ApiReady) {
        Write-Host "Express API is already running on port 8000; reusing it." -ForegroundColor DarkGray
    } else {
        Write-Host "Port 8000 is occupied, but the University Attendance API health check failed." -ForegroundColor Red
        Write-Host "Close the unrelated/stale process using port 8000, then run this launcher again." -ForegroundColor Yellow
        exit 1
    }
} else {
    Write-Host "Starting Express API..." -ForegroundColor Green
    Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$backendDir'; npm start" -WorkingDirectory $backendDir
    $apiReady = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Seconds 1
        if (Test-ApiReady) { $apiReady = $true; break }
    }
    if (-not $apiReady) {
        Write-Host "The API did not become healthy on port 8000. Check the backend terminal for startup errors." -ForegroundColor Red
        exit 1
    }
}

if (Test-ListeningPort 5173) {
    if (Test-FrontendReady) {
        Write-Host "Vite frontend is already running on port 5173; reusing it." -ForegroundColor DarkGray
    } else {
        Write-Host "Port 5173 is occupied, but the Vite frontend could not be reached." -ForegroundColor Red
        Write-Host "Close the unrelated/stale process using port 5173, then run this launcher again." -ForegroundColor Yellow
        exit 1
    }
} else {
    Write-Host "Starting Vite frontend..." -ForegroundColor Green
    Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$frontendDir'; npm run dev" -WorkingDirectory $frontendDir
}
Write-Host "Frontend: http://localhost:5173" -ForegroundColor Cyan
Write-Host "Backend: http://127.0.0.1:8000" -ForegroundColor Cyan
Write-Host "MongoDB: 127.0.0.1:27017" -ForegroundColor Cyan
