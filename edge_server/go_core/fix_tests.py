import os
import re

def replace_in_file(path, regex, repl):
    with open(path, 'r', encoding='utf-8') as f:
        content = f.read()
    new_content = re.sub(regex, repl, content, flags=re.DOTALL)
    if new_content != content:
        with open(path, 'w', encoding='utf-8') as f:
            f.write(new_content)
        print(f"Fixed {path}")

# Fix cloud_client_test.go
replace_in_file(
    r'd:\Study\4_course\VKR\edge_server\go_core\internal\supervisor\cloud_client_test.go',
    r'json\.Unmarshal\(resp\.Configs\[0\]\.Config, &configData\)',
    r'json.Unmarshal([]byte(resp.Configs[0].Config), &configData)'
)

# Fix supervisor_test.go spawner signatures
replace_in_file(
    r'd:\Study\4_course\VKR\edge_server\go_core\internal\supervisor\supervisor_test.go',
    r'func\(ctx context\.Context, cfgRaw \[\]byte, edgeID, sessionToken string\) \(context\.CancelFunc, error\)',
    r'func(ctx context.Context, cfgRaw []byte, edgeID, sessionToken string, pollingEnabled bool) (context.CancelFunc, error)'
)
replace_in_file(
    r'd:\Study\4_course\VKR\edge_server\go_core\internal\supervisor\supervisor_test.go',
    r'Config: cfgRaw1',
    r'Config: string(cfgRaw1)'
)
replace_in_file(
    r'd:\Study\4_course\VKR\edge_server\go_core\internal\supervisor\supervisor_test.go',
    r'Config: cfgRaw2',
    r'Config: string(cfgRaw2)'
)
replace_in_file(
    r'd:\Study\4_course\VKR\edge_server\go_core\internal\supervisor\supervisor_test.go',
    r'Config: \[\]byte\("\{\}"\)',
    r'Config: "{}"'
)

# Fix telemetry_pipeline_test.go runtimeapp.New calls
replace_in_file(
    r'd:\Study\4_course\VKR\edge_server\go_core\tests\integration\telemetry_pipeline_test.go',
    r'process, err := runtimeapp\.New\(ctx, cfg, "", "", (.*?)\)',
    r'process, err := runtimeapp.New(ctx, cfg, "", "", \1, true)'
)

# Fix trust_loss_recovery_test.go
replace_in_file(
    r'd:\Study\4_course\VKR\edge_server\go_core\tests\integration\trust_loss_recovery_test.go',
    r'process, err := runtimeapp\.New\(processCtx, cfg, "", "", transport, (.*?)\)',
    r'process, err := runtimeapp.New(processCtx, cfg, "", "", transport, \1, true)'
)
