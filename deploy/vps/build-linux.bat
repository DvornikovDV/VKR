@echo off
REM Build script for Edge binary for Linux VPS
echo Building Edge Server for linux/amd64...
cd ..\..\edge_server
set GOOS=linux
set GOARCH=amd64
go build -o ..\deploy\vps\vkr-edge .
echo Build complete.
