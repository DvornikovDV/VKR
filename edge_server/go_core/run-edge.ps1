$env:VPS_NODE_ID = "edge-node-01"
$env:INFRA_TOKEN = "dev_infra_token"
$env:CLOUD_URL = "http://127.0.0.1:4000"
.\edge-runtime.exe 2>&1 | Out-File edge-out.log -Encoding utf8
