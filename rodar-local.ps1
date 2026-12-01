$ErrorActionPreference = 'Stop'

$projectRoot = [System.IO.Path]::GetFullPath($PSScriptRoot)
$frontendPort = 3011
$backendPort = 3012
$frontendUrl = "http://127.0.0.1:$frontendPort/"
$healthUrl = "http://127.0.0.1:$backendPort/api/health"
$sessionUrl = "http://127.0.0.1:$backendPort/api/session"
$proxySessionUrl = "http://127.0.0.1:$frontendPort/api/session"
$dataDirectory = Join-Path $projectRoot 'data-local'

$nodeCommand = Get-Command node.exe -ErrorAction Stop
$npmCommand = Get-Command npm.cmd -ErrorAction Stop
$powershellCommand = Get-Command powershell.exe -ErrorAction Stop

function Get-HttpResponse([string]$Url) {
    try {
        return Invoke-WebRequest -Uri $Url -TimeoutSec 3 -UseBasicParsing
    } catch {
        return $null
    }
}

function Test-MotobotFrontend {
    $response = Get-HttpResponse $frontendUrl
    return $null -ne $response -and [int]$response.StatusCode -eq 200 -and $response.Content -match 'MotoBot'
}

function Test-MotobotApi {
    $response = Get-HttpResponse $healthUrl
    return $null -ne $response -and [int]$response.StatusCode -eq 200 -and $response.Content -match '"service"\s*:\s*"motobot"'
}

function Get-ListeningProcesses([int]$Port) {
    $connections = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    foreach ($processId in ($connections | Select-Object -ExpandProperty OwningProcess -Unique)) {
        Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction SilentlyContinue
    }
}

function Clear-StaleProjectListener([int]$Port) {
    $isHealthy = if ($Port -eq $frontendPort) { Test-MotobotFrontend } else { Test-MotobotApi }
    if ($isHealthy) {
        Write-Host "Porta $Port ja esta respondendo ao MotoBot; vou reutiliza-la." -ForegroundColor DarkGreen
        return
    }

    foreach ($process in @(Get-ListeningProcesses $Port)) {
        $commandLine = [string]$process.CommandLine
        $isProjectProcess = $commandLine.IndexOf($projectRoot, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
        if (-not $isProjectProcess -and $Port -eq $frontendPort) {
            $isProjectProcess = $commandLine -match '(?i)vite\.js' -and
                $commandLine -match '(?i)motobot-original[\\/]+vite\.config\.js' -and
                $commandLine -match '(?i)--port\s+3011'
        }

        if (-not $isProjectProcess) {
            $answer = Read-Host "A porta $Port esta ocupada pelo PID $($process.ProcessId) ($($process.Name)). Nao confirmei que pertence a este MotoBot. Encerrar esse PID? (s/N)"
            if ($answer -notmatch '^(s|sim|y|yes)$') {
                throw "A porta $Port continua ocupada. Nenhum processo desconhecido foi encerrado."
            }
        }

        Write-Host "Encerrando processo antigo PID $($process.ProcessId) na porta $Port..." -ForegroundColor Yellow
        Stop-Process -Id ([int]$process.ProcessId) -Force
        Start-Sleep -Seconds 1
    }
}

if (-not (Test-Path (Join-Path $projectRoot '.env'))) {
    Copy-Item (Join-Path $projectRoot '.env.example') (Join-Path $projectRoot '.env')
    Write-Host 'Criei .env a partir de .env.example com o WhatsApp desativado.'
}

$dependencyNames = @('vite', 'express', 'react', 'react-dom', 'lucide-react', 'motion', 'qrcode', 'whatsapp-web.js')
$missingDependencies = @()
foreach ($dependency in $dependencyNames) {
    $searchDirectory = $projectRoot
    $found = $false
    while ($searchDirectory) {
        if (Test-Path (Join-Path $searchDirectory "node_modules\$dependency\package.json")) {
            $found = $true
            break
        }
        $parentDirectory = Split-Path $searchDirectory -Parent
        if (-not $parentDirectory -or $parentDirectory -eq $searchDirectory) {
            break
        }
        $searchDirectory = $parentDirectory
    }
    if (-not $found) {
        $missingDependencies += $dependency
    }
}

if ($missingDependencies.Count -gt 0) {
    Write-Host "Instalando dependencias ausentes: $($missingDependencies -join ', ')"
    Push-Location $projectRoot
    try {
        & $npmCommand.Source install --no-package-lock
        if ($LASTEXITCODE -ne 0) {
            throw 'npm install falhou; confira a saida acima.'
        }
    } finally {
        Pop-Location
    }
}

New-Item -ItemType Directory -Path $dataDirectory -Force | Out-Null

Clear-StaleProjectListener $frontendPort
Clear-StaleProjectListener $backendPort

$frontendReady = Test-MotobotFrontend
$apiReady = Test-MotobotApi
$serverWindow = $null
$frontendWindow = $null
$escapedRoot = $projectRoot.Replace("'", "''")
$escapedDataDirectory = $dataDirectory.Replace("'", "''")

if (-not $apiReady) {
    $serverCode = @(
        "`$Host.UI.RawUI.WindowTitle = 'MotoBot API - porta 3012'"
        "`$env:NODE_ENV = 'development'"
        "`$env:HOST = '127.0.0.1'"
        "`$env:PORT = '3012'"
        "`$env:DATA_DIR = '$escapedDataDirectory'"
        "`$env:ENABLE_WHATSAPP = 'false'"
        "`$env:PUBLIC_URL = 'http://127.0.0.1:3011'"
        "`$env:SETUP_TOKEN = ''"
        "Set-Location -LiteralPath '$escapedRoot'"
        'npm run server'
    ) -join "`n"
    $encodedServerCode = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($serverCode))
    $serverWindow = Start-Process -FilePath $powershellCommand.Source `
        -ArgumentList "-NoProfile -ExecutionPolicy Bypass -NoExit -EncodedCommand $encodedServerCode" `
        -WorkingDirectory $projectRoot -PassThru
    Write-Host "Iniciei o backend em uma janela separada (PID $($serverWindow.Id))."
}

if (-not $frontendReady) {
    $frontendCode = @(
        "`$Host.UI.RawUI.WindowTitle = 'MotoBot Vite - porta 3011'"
        "Set-Location -LiteralPath '$escapedRoot'"
        'npm run dev:vite'
    ) -join "`n"
    $encodedFrontendCode = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($frontendCode))
    $frontendWindow = Start-Process -FilePath $powershellCommand.Source `
        -ArgumentList "-NoProfile -ExecutionPolicy Bypass -NoExit -EncodedCommand $encodedFrontendCode" `
        -WorkingDirectory $projectRoot -PassThru
    Write-Host "Iniciei o frontend em uma janela separada (PID $($frontendWindow.Id))."
}

Write-Host 'Aguardando frontend, API e proxy responderem...'
$deadline = [DateTime]::UtcNow.AddSeconds(45)
do {
    $frontendResponse = Get-HttpResponse $frontendUrl
    $healthResponse = Get-HttpResponse $healthUrl
    $sessionResponse = Get-HttpResponse $sessionUrl
    $proxyResponse = Get-HttpResponse $proxySessionUrl

    $frontendReady = $null -ne $frontendResponse -and [int]$frontendResponse.StatusCode -eq 200 -and $frontendResponse.Content -match 'MotoBot'
    $apiReady = $null -ne $healthResponse -and [int]$healthResponse.StatusCode -eq 200 -and $healthResponse.Content -match '"service"\s*:\s*"motobot"'
    $sessionReady = $null -ne $sessionResponse -and [int]$sessionResponse.StatusCode -eq 200
    $proxyReady = $null -ne $proxyResponse -and [int]$proxyResponse.StatusCode -eq 200

    if ($frontendReady -and $apiReady -and $sessionReady -and $proxyReady) {
        break
    }
    Start-Sleep -Seconds 1
} while ([DateTime]::UtcNow -lt $deadline)

if (-not $frontendReady -or -not $apiReady -or -not $sessionReady -or -not $proxyReady) {
    throw "Inicializacao incompleta. Frontend=$frontendReady, API=$apiReady, /api/session=$sessionReady, proxy=$proxyReady. Consulte as janelas de log."
}

Write-Host ''
Write-Host "Frontend: $frontendUrl (HTTP 200)" -ForegroundColor Green
Write-Host "API:      $sessionUrl (HTTP 200)" -ForegroundColor Green
Write-Host "Proxy:    $proxySessionUrl (HTTP 200)" -ForegroundColor Green
Write-Host 'WhatsApp local: desativado; dados isolados em data-local.'
Write-Host 'Mantenha as janelas do backend e do Vite abertas para acompanhar os logs.'
