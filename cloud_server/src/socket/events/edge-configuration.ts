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

import { edgeConfigurationsService } from '../../services/edge-configurations.service';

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

        console.log(`[config] Received validate result for op ${result.operationId}, success: ${result.success}`);
        
        edgeConfigurationsService.updateOperationState(
            result.operationId,
            ['validating'],
            result.success ? 'stored' : 'validation_failed',
            result.error
        ).then(config => {
            if (result.success) {
                socket.emit('config_stage_request', {
                    operationId: config._id.toString(),
                    edgeId: config.edgeId.toString(),
                    revision: config.revision.toString(),
                    payload: config.payload
                });
            }
        }).catch(err => {
            console.error(`[config] Failed to handle validate result for op ${result.operationId}:`, err);
        });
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

        console.log(`[config] Received stage result for op ${result.operationId}, success: ${result.success}`);
        
        edgeConfigurationsService.updateOperationState(
            result.operationId,
            ['stored', 'staging', 'staged_for_restart'],
            result.success ? 'staged_for_restart' : 'delivery_failed',
            result.error
        ).catch(err => {
            console.error(`[config] Failed to handle stage result for op ${result.operationId}:`, err);
        });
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

        console.log(`[config] Received config_applied for revision ${result.revision}`);
        const revNumber = parseInt(result.revision, 10);
        if (!isNaN(revNumber)) {
            edgeConfigurationsService.markRevisionApplied(edgeId, revNumber)
                .catch(err => console.error(`[config] Failed to mark revision applied:`, err));
        }
    });
}

export function resumePendingConfigurations(socket: Socket, edgeId: string): void {
    edgeConfigurationsService.getPendingOperations(edgeId).then(operations => {
        for (const op of operations) {
            if (op.lifecycleState === 'stored' || op.lifecycleState === 'staging') {
                console.log(`[config] Resuming staging for op ${op._id}, revision ${op.revision}`);
                socket.emit('config_stage_request', {
                    operationId: op._id.toString(),
                    edgeId: op.edgeId.toString(),
                    revision: op.revision.toString(),
                    payload: op.payload
                });
                
                edgeConfigurationsService.updateOperationState(op._id, ['stored', 'staging'], 'staging').catch(err => {
                    console.error(`[config] Failed to update state to staging on resume:`, err);
                });
            }
        }
    }).catch(err => {
        console.error(`[config] Failed to fetch pending operations for resume:`, err);
    });
}

