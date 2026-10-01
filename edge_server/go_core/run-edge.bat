@echo off
set "VPS_NODE_ID=edge-node-01"
set "INFRA_TOKEN=dev_infra_token"
set "CLOUD_URL=http://127.0.0.1:4000"
.\edge-runtime.exe < nul > edge-out.log 2>&1
