import { authorize } from '../../../../src/server/auth.ts';
import { decisionRoomHandlers } from '../../../../src/server/decision-room-http.ts';

export const runtime = 'nodejs';

export function POST(request: Request) {
  return authorize(request, 'RESPONSABLE') ?? decisionRoomHandlers.plan(request);
}
