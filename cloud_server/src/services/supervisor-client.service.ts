import { ENV } from '../config/env';

const SUPERVISOR_TIMEOUT_MS = 5000;

export interface ApplyEdgeConfigParams {
    edgeId: string;
    yamlPayload: string;
    sessionToken: string;
    pollingEnabled: boolean;
}

export type SupervisorCallResult =
    | { ok: true; status: number }
    | { ok: false; status: number; error: string; unreachable?: boolean };

function getSupervisorBaseUrl(): string | undefined {
    const raw = ENV.SUPERVISOR_INTERNAL_URL?.trim();
    if (!raw) {
        return undefined;
    }
    return raw.replace(/\/+$/, '');
}

function buildSupervisorAuthHeaders(extraHeaders?: Record<string, string>): Record<string, string> {
    return {
        Authorization: `Bearer ${ENV.INFRA_TOKEN ?? ''}`,
        ...extraHeaders,
    };
}

async function extractSupervisorError(response: globalThis.Response): Promise<string> {
    let bodyText = '';
    if (typeof response.text === 'function') {
        try {
            bodyText = await response.text();
        } catch {
            bodyText = '';
        }
    }

    const trimmed = bodyText.trim();
    if (!trimmed) {
        return 'Supervisor validation failed';
    }

    try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
            parsed &&
            typeof parsed === 'object' &&
            'error' in parsed &&
            (parsed as { error?: unknown }).error !== undefined
        ) {
            return String((parsed as { error: unknown }).error);
        }
    } catch {
        // Fallback to plain text response body
    }

    return trimmed;
}

async function requestSupervisor(
    url: string,
    init: RequestInit,
    action: 'apply' | 'stop',
    edgeId: string,
): Promise<SupervisorCallResult> {
    try {
        const response = await fetch(url, {
            ...init,
            signal: AbortSignal.timeout(SUPERVISOR_TIMEOUT_MS),
        });

        if (!response.ok) {
            const errorDetails = await extractSupervisorError(response);
            console.warn(
                `[supervisor-client] Supervisor returned ${response.status} on ${action} for edge ${edgeId}: ${errorDetails}`,
            );
            return {
                ok: false,
                status: response.status,
                error: errorDetails,
            };
        }

        return {
            ok: true,
            status: response.status,
        };
    } catch (err) {
        console.warn(
            `[supervisor-client] Failed to reach Supervisor on ${action} for edge ${edgeId}:`,
            err,
        );
        return {
            ok: false,
            status: 503,
            error: 'Edge Supervisor is unreachable',
            unreachable: true,
        };
    }
}

/** Sends a validated configuration apply command to the Edge Supervisor internal HTTP API. */
export async function applyEdgeConfigToSupervisor(
    params: ApplyEdgeConfigParams,
): Promise<SupervisorCallResult> {
    const baseUrl = getSupervisorBaseUrl();
    if (!baseUrl) {
        console.warn(
            `[supervisor-client] SUPERVISOR_INTERNAL_URL is not configured; cannot apply config for edge ${params.edgeId}`,
        );
        return {
            ok: false,
            status: 503,
            error: 'Edge Supervisor is unreachable',
            unreachable: true,
        };
    }

    const url = `${baseUrl}/api/internal/supervisor/apply/${params.edgeId}`;
    return requestSupervisor(
        url,
        {
            method: 'POST',
            headers: buildSupervisorAuthHeaders({
                'Content-Type': 'application/x-yaml',
                'X-Session-Token': params.sessionToken,
                'X-Polling-Enabled': params.pollingEnabled ? 'true' : 'false',
            }),
            body: params.yamlPayload,
        },
        'apply',
        params.edgeId,
    );
}

/** Sends a stop command for an edge context to the Edge Supervisor internal HTTP API without throwing. */
export async function stopEdgeInSupervisor(edgeId: string): Promise<SupervisorCallResult> {
    const baseUrl = getSupervisorBaseUrl();
    if (!baseUrl) {
        return {
            ok: false,
            status: 503,
            error: 'Edge Supervisor is unreachable',
            unreachable: true,
        };
    }

    const url = `${baseUrl}/api/internal/supervisor/stop/${edgeId}`;
    return requestSupervisor(
        url,
        {
            method: 'DELETE',
            headers: buildSupervisorAuthHeaders(),
        },
        'stop',
        edgeId,
    );
}
