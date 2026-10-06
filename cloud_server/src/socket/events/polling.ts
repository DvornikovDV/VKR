import { type Server as IOServer, type Socket } from 'socket.io';
import { getConnectedEdgeSocketCount } from '../io';
import { EdgeServer } from '../../models/EdgeServer';

export function registerPollingStatusHandler(socket: Socket, io: IOServer, edgeId: string): void {
    socket.on('polling_status', (payload: unknown) => {
        void (async () => {
            try {
                if (!payload || typeof payload !== 'object') return;
                const status = payload as { edgeId: string; pollingEnabled: boolean };
                if (status.edgeId !== edgeId) return;

                const edgeServer = await EdgeServer.findById(edgeId).select('availability').lean().exec();

                io.to(edgeId).emit('edge_status', {
                    edgeId,
                    online: getConnectedEdgeSocketCount(edgeId) > 0,
                    lastSeenAt: edgeServer?.availability?.lastSeenAt?.toISOString() ?? new Date().toISOString(),
                    pollingEnabled: status.pollingEnabled
                });
            } catch (error) {
                console.error(`[edge] Failed to handle polling_status for edge ${edgeId}:`, error);
            }
        })();
    });
}
