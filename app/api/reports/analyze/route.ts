import { authorize } from '../../../../src/server/auth.ts';
import { reportHandlers } from '../../../../src/server/report-http.ts';

export const runtime = 'nodejs';

export function POST(request: Request) {
  return authorize(request, 'AGRICULTEUR') ?? reportHandlers.analyze(request);
}
