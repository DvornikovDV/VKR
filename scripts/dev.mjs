import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const GRACEFUL_SHUTDOWN_TIMEOUT_MS = 8000;
const HEALTH_POLL_INTERVAL_MS = 250;

const COLORS = {
    reset: '\x1b[0m',
    cyan: '\x1b[36m',
    green: '\x1b[32m',
    yellow: '\x1b[33m',
    red: '\x1b[31m',
    dim: '\x1b[2m',
};

const useColor = Boolean(process.stdout.isTTY);

function colorize(color, text) {
    if (!useColor) return text;
    return `${COLORS[color] ?? ''}${text}${COLORS.reset}`;
}

function logSystem(message, isError = false) {
    const stream = isError ? process.stderr : process.stdout;
    stream.write(`${colorize('dim', '[dev]')} ${message}\n`);
}

function ensureCloudEnv() {
    const src = path.join(ROOT_DIR, 'deploy', 'local', '.env.dev');
    const dest = path.join(ROOT_DIR, 'cloud_server', '.env');
    if (!fs.existsSync(dest)) {
        fs.copyFileSync(src, dest);
        logSystem('Created cloud_server/.env from deploy/local/.env.dev');
    }
    return dest;
}

function parseEnvFile(filePath) {
    const parsed = {};
    if (!fs.existsSync(filePath)) return parsed;

    const raw = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of raw.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIndex = line.indexOf('=');
        if (eqIndex <= 0) continue;
        const key = line.slice(0, eqIndex).trim();
        let value = line.slice(eqIndex + 1).trim();
        if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
        ) {
            value = value.slice(1, -1);
        }
        parsed[key] = value;
    }
    return parsed;
}

function pipePrefixedLines(stream, prefix, color, targetStream) {
    if (!stream) return;
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    const coloredPrefix = colorize(color, `[${prefix}]`);
    rl.on('line', (line) => {
        targetStream.write(`${coloredPrefix} ${line}\n`);
    });
}

function delay(ms, abortSignal) {
    return new Promise((resolve, reject) => {
        if (abortSignal.aborted) {
            reject(new Error('Aborted'));
            return;
        }
        const timer = setTimeout(() => {
            abortSignal.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(new Error('Aborted'));
        };
        abortSignal.addEventListener('abort', onAbort, { once: true });
    });
}

async function waitForHealth(healthUrl, abortSignal) {
    while (!abortSignal.aborted) {
        try {
            const timeoutSignal = AbortSignal.timeout(1000);
            const combinedSignal = AbortSignal.any([abortSignal, timeoutSignal]);
            const res = await fetch(healthUrl, { signal: combinedSignal });
            if (res.ok) {
                return;
            }
        } catch {
            if (abortSignal.aborted) {
                throw new Error('Aborted while waiting for cloud_server health');
            }
        }
        await delay(HEALTH_POLL_INTERVAL_MS, abortSignal);
    }
    throw new Error('Aborted while waiting for cloud_server health');
}

function buildEdgeBinary(edgeDir, outputPath, abortSignal) {
    return new Promise((resolve, reject) => {
        if (abortSignal.aborted) {
            reject(new Error('Aborted before building edge-runtime'));
            return;
        }

        const builder = spawn('go', ['build', '-o', outputPath, './cmd/edge-runtime'], {
            cwd: edgeDir,
            env: process.env,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
        });

        pipePrefixedLines(builder.stdout, 'edge-build', 'yellow', process.stdout);
        pipePrefixedLines(builder.stderr, 'edge-build', 'yellow', process.stderr);

        const onAbort = () => {
            forceKillTree(builder.pid);
        };
        abortSignal.addEventListener('abort', onAbort, { once: true });

        builder.on('error', (err) => {
            abortSignal.removeEventListener('abort', onAbort);
            reject(err);
        });

        builder.on('close', (code) => {
            abortSignal.removeEventListener('abort', onAbort);
            if (abortSignal.aborted) {
                reject(new Error('Edge build aborted'));
                return;
            }
            if (code !== 0) {
                reject(new Error(`go build exited with code ${code ?? 1}`));
                return;
            }
            resolve();
        });
    });
}

function forceKillTree(pid) {
    if (!pid) return;
    if (process.platform === 'win32') {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
        });
        killer.unref();
        return;
    }

    try {
        process.kill(pid, 'SIGKILL');
    } catch {
        // Process already exited.
    }
}

function main() {
    const cloudEnvPath = ensureCloudEnv();
    const fileEnv = parseEnvFile(cloudEnvPath);
    const cloudHost = process.env.HOST || fileEnv.HOST || '127.0.0.1';
    const cloudPort = process.env.PORT || fileEnv.PORT || '4000';
    const infraToken = process.env.INFRA_TOKEN || fileEnv.INFRA_TOKEN;
    const supervisorHost = process.env.SUPERVISOR_INTERNAL_HOST || fileEnv.SUPERVISOR_INTERNAL_HOST || '127.0.0.1';
    const supervisorPort = process.env.SUPERVISOR_INTERNAL_PORT || fileEnv.SUPERVISOR_INTERNAL_PORT || '8081';
    const vpsNodeId = process.env.VPS_NODE_ID || fileEnv.VPS_NODE_ID || 'edge-node-01';

    if (!infraToken) {
        logSystem('INFRA_TOKEN is missing in cloud_server/.env and environment', true);
        process.exit(1);
    }

    const cloudUrl = process.env.CLOUD_URL || `http://${cloudHost}:${cloudPort}`;
    const healthUrl = `${cloudUrl.replace(/\/+$/, '')}/health`;
    const edgeDir = path.join(ROOT_DIR, 'edge_server', 'go_core');
    const edgeBinaryPath = path.join(
        os.tmpdir(),
        `vkr-edge-runtime-dev-${process.pid}${process.platform === 'win32' ? '.exe' : ''}`,
    );

    const abortController = new AbortController();
    const activeChildren = new Map();
    let shuttingDown = false;
    let exitCode = 0;
    let forceKillTimer = null;

    const cleanupEdgeBinary = () => {
        try {
            fs.rmSync(edgeBinaryPath, { force: true });
        } catch {
            // Best-effort cleanup of temp binary.
        }
    };

    const finalizeIfDone = () => {
        if (activeChildren.size === 0 && shuttingDown) {
            if (forceKillTimer) clearTimeout(forceKillTimer);
            cleanupEdgeBinary();
            process.exit(exitCode);
        }
    };

    const shutdown = ({ reason, signal, forceImmediate = false, code = 0 }) => {
        if (!shuttingDown) {
            shuttingDown = true;
            exitCode = code;
            abortController.abort();
            logSystem(`Stopping services (${reason})...`);
        } else if (code !== 0 && exitCode === 0) {
            exitCode = code;
        }

        if (activeChildren.size === 0) {
            cleanupEdgeBinary();
            process.exit(exitCode);
            return;
        }

        if (forceImmediate) {
            for (const entry of activeChildren.values()) {
                forceKillTree(entry.child.pid);
            }
            return;
        }

        if (process.platform !== 'win32') {
            const targetSignal = signal === 'SIGTERM' ? 'SIGTERM' : 'SIGINT';
            for (const entry of activeChildren.values()) {
                try {
                    entry.child.kill(targetSignal);
                } catch {
                    // Process already exited.
                }
            }
        }
        // On Windows, Ctrl+C delivers CTRL_C_EVENT to all console-attached child processes
        // directly; avoid child.kill('SIGINT') because Node maps it to TerminateProcess.

        if (!forceKillTimer) {
            forceKillTimer = setTimeout(() => {
                for (const entry of activeChildren.values()) {
                    logSystem(`Force-terminating ${entry.name} (pid ${entry.child.pid}) after timeout`, true);
                    forceKillTree(entry.child.pid);
                }
            }, GRACEFUL_SHUTDOWN_TIMEOUT_MS);
            forceKillTimer.unref();
        }
    };

    const launchService = ({ name, color, command, args, cwd, env }) => {
        if (shuttingDown) return;

        const child = spawn(command, args, {
            cwd,
            env: {
                ...process.env,
                ...(useColor ? { FORCE_COLOR: '1' } : {}),
                ...env,
            },
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: false,
        });

        activeChildren.set(name, { name, child });
        pipePrefixedLines(child.stdout, name, color, process.stdout);
        pipePrefixedLines(child.stderr, name, color, process.stderr);

        child.on('error', (err) => {
            logSystem(`${name} failed to start: ${err.message}`, true);
            activeChildren.delete(name);
            if (!shuttingDown) {
                shutdown({ reason: `${name} spawn error`, forceImmediate: true, code: 1 });
            } else {
                finalizeIfDone();
            }
        });

        child.on('close', (code, signal) => {
            activeChildren.delete(name);
            const detail = signal ? `signal ${signal}` : `code ${code ?? 0}`;
            logSystem(`${name} exited (${detail})`);

            if (!shuttingDown) {
                const failed = code !== 0 && code !== null;
                shutdown({
                    reason: `${name} exited`,
                    forceImmediate: true,
                    code: failed ? (code ?? 1) : 0,
                });
            } else {
                finalizeIfDone();
            }
        });
    };

    const onSignal = (signal) => {
        if (shuttingDown) {
            logSystem(`Received second ${signal}; forcing immediate shutdown`, true);
            shutdown({ reason: signal, forceImmediate: true, code: exitCode });
            return;
        }
        shutdown({
            reason: signal,
            signal,
            forceImmediate: process.platform === 'win32' && signal === 'SIGTERM',
            code: 0,
        });
    };

    process.on('SIGINT', () => onSignal('SIGINT'));
    process.on('SIGTERM', () => onSignal('SIGTERM'));

    launchService({
        name: 'cloud',
        color: 'cyan',
        command: process.execPath,
        args: ['./node_modules/ts-node/dist/bin.js', 'src/app.ts'],
        cwd: path.join(ROOT_DIR, 'cloud_server'),
    });

    launchService({
        name: 'client',
        color: 'green',
        command: process.execPath,
        args: ['./node_modules/vite/bin/vite.js'],
        cwd: path.join(ROOT_DIR, 'client'),
    });

    logSystem(`Building edge-runtime and waiting for ${healthUrl}...`);
    Promise.all([
        buildEdgeBinary(edgeDir, edgeBinaryPath, abortController.signal),
        waitForHealth(healthUrl, abortController.signal),
    ])
        .then(() => {
            if (shuttingDown) return;
            launchService({
                name: 'edge',
                color: 'yellow',
                command: edgeBinaryPath,
                args: [],
                cwd: edgeDir,
                env: {
                    VPS_NODE_ID: vpsNodeId,
                    INFRA_TOKEN: infraToken,
                    CLOUD_URL: cloudUrl,
                    SUPERVISOR_INTERNAL_HOST: supervisorHost,
                    SUPERVISOR_INTERNAL_PORT: supervisorPort,
                },
            });
        })
        .catch((err) => {
            if (!shuttingDown) {
                logSystem(`Failed to prepare edge service: ${err.message}`, true);
                shutdown({ reason: 'edge startup failed', forceImmediate: true, code: 1 });
            }
        });
}

main();
