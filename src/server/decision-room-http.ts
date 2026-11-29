import { openFoundation } from './foundation.ts';
import { errorResponse, readRequest, reply, requireLocalRequest } from './local-http.ts';

type Foundation = ReturnType<typeof openFoundation>;
const openLocalFoundation = () => openFoundation({ path: process.env.GHAYTH_DB_PATH || undefined });

export function createDecisionRoomHandlers({ open = openLocalFoundation } = {}) {
  function withFoundation<T>(operation: (foundation: Foundation) => T) {
    const foundation = open();
    try {
      return reply(operation(foundation));
    } finally {
      foundation.close();
    }
  }

  function read(request: Request) {
    try {
      requireLocalRequest(request, false);
      return withFoundation((foundation) => foundation.readDecisionRoom());
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function write<T>(request: Request, operation: (foundation: Foundation, input: T) => unknown) {
    try {
      const input = await readRequest(request);
      return withFoundation((foundation) => operation(foundation, input as T));
    } catch (error) {
      return errorResponse(error);
    }
  }

  return {
    read,
    plan: (request: Request) => write<Parameters<Foundation['recalculate']>[0]>(request,
      (foundation, input) => foundation.recalculate(input)),
    access: (request: Request, id: string) => write<Parameters<Foundation['updateFarmAccess']>[1]>(request,
      (foundation, input) => foundation.updateFarmAccess(id, input)),
    decide: (request: Request, id: string) => write<Parameters<Foundation['decide']>[1]>(request,
      (foundation, input) => foundation.decide(id, input)),
  };
}

export const decisionRoomHandlers = createDecisionRoomHandlers();
