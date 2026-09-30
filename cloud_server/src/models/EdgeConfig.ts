import { Schema, model, type Document, type Types } from 'mongoose';

export interface IEdgeConfig extends Document {
    nodeId: string;
    edgeId: Types.ObjectId;
    config: Record<string, any>;
    createdAt: Date;
    updatedAt: Date;
}

const EdgeConfigSchema = new Schema<IEdgeConfig>(
    {
        nodeId: {
            type: String,
            required: true,
            index: true,
        },
        edgeId: {
            type: Schema.Types.ObjectId,
            ref: 'EdgeServer',
            required: true,
        },
        config: {
            type: Schema.Types.Mixed,
            required: true,
        },
    },
    {
        timestamps: true,
        versionKey: false,
    }
);

EdgeConfigSchema.index({ nodeId: 1, edgeId: 1 }, { unique: true });

export const EdgeConfig = model<IEdgeConfig>('EdgeConfig', EdgeConfigSchema);
