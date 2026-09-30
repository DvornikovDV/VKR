import re
import glob

files = glob.glob(r'D:\Study\4_course\VKR\edge_server\go_core\tests\integration\*.go')

def fix_new_test(m):
    # m.group(1) is the arguments inside NewWithSourceFactoriesForTest(...)
    args = [x.strip() for x in m.group(1).split(',')]
    if len(args) == 4:
        # ctx, cfg, transport, factories
        args.insert(2, '""')
        args.insert(3, '""')
    
    # ensure "mock-token" is added before bridge options
    if '"mock-token"' not in args:
        if len(args) == 6:
            args.append('"mock-token"')
        elif len(args) > 6:
            args.insert(6, '"mock-token"')
            
    return 'runtimeapp.NewWithSourceFactoriesForTest(' + ', '.join(args) + ')'

def fix_new(m):
    args = [x.strip() for x in m.group(1).split(',')]
    if len(args) == 3:
        # ctx, cfg, transport
        args.insert(2, '""')
        args.insert(3, '""')
        
    if '"mock-token"' not in args:
        args.append('"mock-token"')
        
    return 'runtimeapp.New(' + ', '.join(args) + ')'

for path in files:
    with open(path, 'r', encoding='utf-8') as f:
        content = f.read()
    
    content = re.sub(r'runtimeapp\.NewWithSourceFactoriesForTest\((.*?)\)', fix_new_test, content, flags=re.DOTALL)
    content = re.sub(r'runtimeapp\.New\((.*?)\)', fix_new, content, flags=re.DOTALL)
    
    with open(path, 'w', encoding='utf-8') as f:
        f.write(content)
