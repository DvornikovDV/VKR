import express from 'express';
import cors from 'cors';
import http from 'http';
import mongoose from 'mongoose';
import { ENV } from './config/env';
import { connectDatabase, disconnectDatabase } from './database/mongoose';
import { ensureTelemetryCollection } from './models/Telemetry';
import { closeSocketIO, initSocketIO } from './socket/io';
import { TelemetryAggregatorService } from './services/telemetry-aggregator.service';
import { errorMiddleware, notFoundMiddleware } from './api/middlewares/error.middleware';
import apiRouter from './api/routes';
import authRouter from './api/auth.routes';
import internalEdgeNodesRouter from './routes/internal/edgeNodes';
import { setupSwagger } from './api/swagger';
import { provisionDefaultAdmin } from './scripts/seed';

const app = express();
const server = http.createServer(app);

// ── Middleware ────────────────────────────────────────────────────────────
app.use(cors({ origin: ENV.CORS_ORIGINS, credentials: true }));
app.use(express.json({ limit: ENV.REQUEST_BODY_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: ENV.REQUEST_BODY_LIMIT }));
app.use(express.text({ type: ['text/plain', 'text/yaml', 'application/yaml'], limit: ENV.REQUEST_BODY_LIMIT }));

// ── Socket.IO ─────────────────────────────────────────────────────────────
initSocketIO(server);

// ── Swagger ───────────────────────────────────────────────────────────────
setupSwagger(app);

// ── Routes ───────────────────────────────────────────────────────────────
// Auth: /api/auth/register, /api/auth/login
app.use('/api', authRouter);
// API resources: /api/diagrams, /api/edge-servers, etc.
app.use('/api', apiRouter);
// Internal API resources: /api/internal/edge-nodes
app.use('/api/internal/edge-nodes', internalEdgeNodesRouter);

// ── Health check ──────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ── Error handling (must be last) ─────────────────────────────────────────
app.use(notFoundMiddleware);
app.use(errorMiddleware);

// ── Startup ───────────────────────────────────────────────────────────────
async function start(): Promise<void> {
    await connectDatabase();
    try {
        await provisionDefaultAdmin();
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[seed] Startup provisioning skipped due to invalid default admin config: ${message}`);
    }
    await ensureTelemetryCollection(mongoose.connection);

    server.listen(ENV.PORT, ENV.HOST, () => {
        console.log(`[cloud-server] Running on http://${ENV.HOST}:${ENV.PORT} (${ENV.NODE_ENV})`);
    });
}

// ── Graceful shutdown ─────────────────────────────────────────────────────
let shutdownPromise: Promise<void> | null = null;

export function shutdown(signal: string): Promise<void> {
    if (shutdownPromise) {
        return shutdownPromise;
    }

    shutdownPromise = (async () => {
        console.log(`\n[cloud-server] Received ${signal}. Shutting down gracefully...`);

        // Force exit after 10s if graceful shutdown hangs
        const forceTimer = setTimeout(() => {
            console.error('[cloud-server] Forced exit after timeout');
            process.exit(1);
        }, 10_000);
        forceTimer.unref();

        try {
            await closeSocketIO(server);
            await TelemetryAggregatorService.drain({ force: true });
            await disconnectDatabase();
            clearTimeout(forceTimer);
            console.log('[cloud-server] Shutdown complete');
            process.exit(0);
        } catch (err: unknown) {
            clearTimeout(forceTimer);
            console.error('[cloud-server] Error during shutdown:', err);
            process.exit(1);
        }
    })();

    return shutdownPromise;
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

// Only start the HTTP server when executed directly (not when imported in tests)
if (require.main === module) {
    start().catch((err: unknown) => {
        console.error('[cloud-server] Fatal startup error:', err);
        process.exit(1);
    });
}

export { app, server };
