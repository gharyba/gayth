import { decisionRoomHandlers } from '../../../../../../src/server/decision-room-http.ts';

export const runtime = 'nodejs';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return decisionRoomHandlers.decide(request, id);
}
