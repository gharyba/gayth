import { authorize } from '../../../../../../src/server/auth.ts';
import { decisionRoomHandlers } from '../../../../../../src/server/decision-room-http.ts';

export const runtime = 'nodejs';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = authorize(request, 'RESPONSABLE');
  if (denied) return denied;
  const { id } = await params;
  return decisionRoomHandlers.decide(request, id);
}
