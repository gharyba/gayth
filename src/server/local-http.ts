import { FoundationError } from './state.ts';

const maxBodyBytes = 24_576;
const loopbackHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

class ForbiddenOriginError extends Error {}

export function requireLocalRequest(request: Request, requireOrigin: boolean) {
  const url = new URL(request.url);
  const host = request.headers.get('host') ?? url.host;
  const origin = request.headers.get('origin');
  const fetchSite = request.headers.get('sec-fetch-site');
  if (!loopbackHost.test(host) || !['http:', 'https:'].includes(url.protocol)
    || (origin === null ? requireOrigin : origin !== `${url.protocol}//${host.toLowerCase()}`)
    || (fetchSite !== null && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
    throw new ForbiddenOriginError();
  }
}

export function reply(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function readRequest(request: Request): Promise<unknown> {
  requireLocalRequest(request, true);
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    || Number(request.headers.get('content-length')) > maxBodyBytes || !request.body) {
    throw new FoundationError(400, 'invalid_request');
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let count = 0;
  let body = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(body + decoder.decode());
      count += value.length;
      if (count > maxBodyBytes) throw new Error('request body too large');
      body += decoder.decode(value, { stream: true });
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    throw new FoundationError(400, 'invalid_request');
  } finally {
    reader.releaseLock();
  }
}

export function errorResponse(error: unknown) {
  if (error instanceof FoundationError) return reply({ error: error.code }, error.status);
  if (error instanceof ForbiddenOriginError) return reply({ error: 'forbidden_origin' }, 403);
  return reply({ error: 'internal_error' }, 500);
}
