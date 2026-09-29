import { type Socket } from 'socket.io';
import { isTrustedEdgeSocket } from './edge-runtime-session';

export interface EdgeConfigValidateResult {
    operationId: string;
    edgeId: string;
    revision: string;
    success: boolean;
    error?: string;
}

export interface EdgeConfigStageResult {
    operationId: string;
    edgeId: string;
    revision: string;
    success: boolean;
    error?: string;
}

export interface EdgeConfigApplied {
    edgeId: string;
    revision: string;
}

function isValidString(val: any): boolean {
    return typeof val === 'string' && val.trim().length > 0;
}

function isValidBoolean(val: any): boolean {
    return typeof val === 'boolean';
}

function parseValidateResult(payload: any, edgeId: string): EdgeConfigValidateResult | null {
    if (!payload || typeof payload !== 'object') {
        return null;
    }
    if (!isValidString(payload.operationId)) return null;
    if (payload.edgeId !== edgeId) return null;
    if (!isValidString(payload.revision)) return null;
    if (!isValidBoolean(payload.success)) return null;
    if (payload.error !== undefined && typeof payload.error !== 'string') return null;

    return {
        operationId: payload.operationId.trim(),
        edgeId: edgeId,
        revision: payload.revision.trim(),
        success: payload.success,
        error: payload.error ? payload.error.trim() : undefined,
    };
}

function parseStageResult(payload: any, edgeId: string): EdgeConfigStageResult | null {
    if (!payload || typeof payload !== 'object') {
        return null;
    }
    if (!isValidString(payload.operationId)) return null;
    if (payload.edgeId !== edgeId) return null;
    if (!isValidString(payload.revision)) return null;
    if (!isValidBoolean(payload.success)) return null;
    if (payload.error !== undefined && typeof payload.error !== 'string') return null;

    return {
        operationId: payload.operationId.trim(),
        edgeId: edgeId,
        revision: payload.revision.trim(),
        success: payload.success,
        error: payload.error ? payload.error.trim() : undefined,
    };
}

function parseConfigApplied(payload: any, edgeId: string): EdgeConfigApplied | null {
    if (!payload || typeof payload !== 'object') {
        return null;
    }
    if (payload.edgeId !== edgeId) return null;
    if (!isValidString(payload.revision)) return null;

    return {
        edgeId: edgeId,
        revision: payload.revision.trim(),
    };
}

export function registerEdgeConfigurationHandlers(socket: Socket, edgeId: string): void {
    socket.on('config_validate_result', (payload: any) => {
        if (!isTrustedEdgeSocket(socket, edgeId)) {
            console.warn(`[config] Ignoring config_validate_result from untrusted socket for edge ${edgeId}`);
            return;
        }

        const result = parseValidateResult(payload, edgeId);
        if (!result) {
            console.warn(`[config] Invalid config_validate_result payload from edge ${edgeId}:`, payload);
            return;
        }

        // T013: Orchestrate with edge-configurations.service.ts
        console.log(`[config] Received validate result for op ${result.operationId}, success: ${result.success}`);
    });

    socket.on('config_stage_result', (payload: any) => {
        if (!isTrustedEdgeSocket(socket, edgeId)) {
            console.warn(`[config] Ignoring config_stage_result from untrusted socket for edge ${edgeId}`);
            return;
        }

        const result = parseStageResult(payload, edgeId);
        if (!result) {
            console.warn(`[config] Invalid config_stage_result payload from edge ${edgeId}:`, payload);
            return;
        }

        // T013: Orchestrate with edge-configurations.service.ts
        console.log(`[config] Received stage result for op ${result.operationId}, success: ${result.success}`);
    });

    socket.on('config_applied', (payload: any) => {
        if (!isTrustedEdgeSocket(socket, edgeId)) {
            console.warn(`[config] Ignoring config_applied from untrusted socket for edge ${edgeId}`);
            return;
        }

        const result = parseConfigApplied(payload, edgeId);
        if (!result) {
            console.warn(`[config] Invalid config_applied payload from edge ${edgeId}:`, payload);
            return;
        }

        // T017: Advance Cloud state to applied
        console.log(`[config] Received config_applied for revision ${result.revision}`);
    });
}
