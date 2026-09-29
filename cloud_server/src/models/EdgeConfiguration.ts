import { Schema, model, type Document, type Types } from 'mongoose';

import { EDGE_CONFIGURATION_LIFECYCLE_STATES, type EdgeConfigurationLifecycleState } from '../types';

export interface IEdgeConfiguration extends Document {
    _id: Types.ObjectId;
    edgeId: Types.ObjectId;
    revision: number;
    payloadFingerprint: string;
    payload: string; // the protected YAML
    requestedBy: Types.ObjectId;
    idempotencyKey: string;
    lifecycleState: EdgeConfigurationLifecycleState;
    createdAt: Date;
    updatedAt: Date;
    errorMetadata: Record<string, any> | null;
}

const EdgeConfigurationSchema = new Schema<IEdgeConfiguration>(
    {
        edgeId: {
            type: Schema.Types.ObjectId,
            ref: 'EdgeServer',
            required: true,
            index: true,
        },
        revision: {
            type: Number,
            required: true,
        },
        payloadFingerprint: {
            type: String,
            required: true,
        },
        payload: {
            type: String,
            required: true,
        },
        requestedBy: {
            type: Schema.Types.ObjectId,
            ref: 'User',
            required: true,
        },
        idempotencyKey: {
            type: String,
            required: true,
        },
        lifecycleState: {
            type: String,
            enum: EDGE_CONFIGURATION_LIFECYCLE_STATES,
            required: true,
        },
        errorMetadata: {
            type: Schema.Types.Mixed,
            default: null,
        },
    },
    {
        versionKey: false,
        strict: true,
        timestamps: true,
    },
);

EdgeConfigurationSchema.index({ edgeId: 1, revision: 1 }, { unique: true });
EdgeConfigurationSchema.index({ idempotencyKey: 1 }, { unique: true });

export const EdgeConfiguration = model<IEdgeConfiguration>('EdgeConfiguration', EdgeConfigurationSchema);
