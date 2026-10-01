@echo off
setlocal

:: Path to the repository root
set "REPO_ROOT=%~dp0..\.."

:: Copy .env.dev to cloud_server/.env so dotenv picks it up
echo Copying .env.dev to cloud_server\.env...
copy /Y "%~dp0.env.dev" "%REPO_ROOT%\cloud_server\.env" >nul

:: Set environment variables for Edge
set VPS_NODE_ID=edge-node-01
set INFRA_TOKEN=dev_infra_token
set CLOUD_URL=http://127.0.0.1:4000

echo Starting Cloud Server...
start "Cloud Server" cmd /c "cd /d %REPO_ROOT%\cloud_server && npm run dev"

echo Waiting for Cloud Server to listen on port 4000...
:loop
powershell -Command "$tcp = New-Object System.Net.Sockets.TcpClient; try { $tcp.Connect('127.0.0.1', 4000); exit 0 } catch { exit 1 } finally { $tcp.Dispose() }" >nul 2>&1
if %errorlevel% neq 0 (
    timeout /t 1 >nul
    goto loop
)
echo Cloud Server is up!

echo Starting Edge Server...
start "Edge Server" cmd /c "cd /d %REPO_ROOT%\edge_server\go_core && go run ./cmd/edge-runtime"

echo Starting Client...
start "Client" cmd /c "cd /d %REPO_ROOT%\client && npm run dev"

echo All services started locally!
endlocal
