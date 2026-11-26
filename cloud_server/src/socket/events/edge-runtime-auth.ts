import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { EdgeServer } from '../../models/EdgeServer';
import type { AuthenticatedEdgeContext } from './edge-runtime-session';
import jwt from 'jsonwebtoken';
import { ENV } from '../../config/env';

type EdgeAuthFailureCode =
    | 'edge_not_found'
    | 'blocked'
    | 'invalid_credential';

type EdgeAuthSuccess = {
    ok: true;
    context: AuthenticatedEdgeContext;
};

type EdgeAuthFailure = {
    ok: false;
    code: EdgeAuthFailureCode;
};

type EdgeHandshakeDocument = {
    _id: mongoose.Types.ObjectId;
    lifecycleState: 'Active' | 'Blocked';
    persistentCredential: {
        version: number;
        secretHash: string;
    } | null;
};

function loadEdgeHandshakeDocument(edgeId: string) {
    return EdgeServer.findById(edgeId)
        .select('lifecycleState persistentCredential')
        .lean<EdgeHandshakeDocument | null>();
}

async function resolveFinalAuthFailure(edgeId: string): Promise<EdgeAuthFailure> {
    const currentEdge = await loadEdgeHandshakeDocument(edgeId).exec();
    if (!currentEdge) {
        return { ok: false, code: 'edge_not_found' };
    }

    if (currentEdge.lifecycleState === 'Blocked') {
        return { ok: false, code: 'blocked' };
    }

    return { ok: false, code: 'invalid_credential' };
}

function normalizeEdgeHandshakePayload(
    socket: { handshake: { auth?: Record<string, unknown> } },
): { edgeId: string; credentialSecret?: string; sessionToken?: string } | null {
    const auth = socket.handshake.auth;
    const edgeId = typeof auth?.['edgeId'] === 'string' ? auth['edgeId'].trim() : '';
    const credentialSecret =
        typeof auth?.['credentialSecret'] === 'string' ? auth['credentialSecret'].trim() : undefined;
    const sessionToken =
        typeof auth?.['sessionToken'] === 'string' ? auth['sessionToken'].trim() : undefined;

    if (!edgeId || (!credentialSecret && !sessionToken)) {
        return null;
    }

    // Do not keep backward compatibility with removed legacy auth payload fields.
    if (Object.prototype.hasOwnProperty.call(auth ?? {}, 'credentialMode')) {
        return null;
    }

    return {
        edgeId,
        credentialSecret,
        sessionToken,
    };
}

export async function authenticatePersistentEdgeRuntime(
    socket: { handshake: { auth?: Record<string, unknown> } },
): Promise<EdgeAuthSuccess | EdgeAuthFailure> {
    const payload = normalizeEdgeHandshakePayload(socket);
    if (!payload) {
        return { ok: false, code: 'invalid_credential' };
    }

    if (!mongoose.isValidObjectId(payload.edgeId)) {
        return { ok: false, code: 'invalid_credential' };
    }

    const edge = await loadEdgeHandshakeDocument(payload.edgeId).exec();

    if (!edge) {
        return { ok: false, code: 'edge_not_found' };
    }

    if (edge.lifecycleState === 'Blocked') {
        return { ok: false, code: 'blocked' };
    }

    if (payload.sessionToken) {
        try {
            const decoded = jwt.verify(payload.sessionToken, ENV.JWT_SECRET) as {
                edgeId?: unknown;
                tokenType?: unknown;
                credentialVersion?: unknown;
            };
            if (
                typeof decoded !== 'object' ||
                decoded === null ||
                decoded.edgeId !== payload.edgeId ||
                decoded.tokenType !== 'edge_session'
            ) {
                return { ok: false, code: 'invalid_credential' };
            }

            if (
                decoded.credentialVersion !== undefined &&
                (typeof decoded.credentialVersion !== 'number' ||
                    decoded.credentialVersion !== edge.persistentCredential?.version)
            ) {
                return { ok: false, code: 'invalid_credential' };
            }

            return {
                ok: true,
                context: {
                    edgeId: edge._id.toString(),
                    lifecycleState: 'Active',
                    credentialVersion: edge.persistentCredential?.version ?? 0,
                },
            };
        } catch {
            return { ok: false, code: 'invalid_credential' };
        }
    }

    const persistentCredential = edge.persistentCredential;
    if (!persistentCredential?.secretHash || !payload.credentialSecret) {
        return { ok: false, code: 'invalid_credential' };
    }

    const valid = await bcrypt.compare(payload.credentialSecret, persistentCredential.secretHash);
    if (!valid) {
        return { ok: false, code: 'invalid_credential' };
    }

    const finalizedEdge = await EdgeServer.findOneAndUpdate(
        {
            _id: edge._id,
            lifecycleState: 'Active',
            'persistentCredential.version': persistentCredential.version,
            'persistentCredential.secretHash': persistentCredential.secretHash,
        },
        {
            $set: {
                'persistentCredential.lastAcceptedAt': new Date(),
            },
        },
        {
            new: true,
        },
    )
        .select('persistentCredential')
        .lean<{ persistentCredential: { version: number } | null } | null>()
        .exec();

    if (!finalizedEdge?.persistentCredential) {
        return await resolveFinalAuthFailure(edge._id.toString());
    }

    return {
        ok: true,
        context: {
            edgeId: edge._id.toString(),
            lifecycleState: 'Active',
            credentialVersion: finalizedEdge.persistentCredential.version,
        },
    };
}
