import { authorize } from '../../../src/server/auth.ts';
import { decisionRoomHandlers } from '../../../src/server/decision-room-http.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return authorize(request, 'RESPONSABLE') ?? decisionRoomHandlers.read(request);
}
