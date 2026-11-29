import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { errorResponse, readRequest, reply, requireLocalRequest } from './local-http.ts';

export type Role = 'AGRICULTEUR' | 'RESPONSABLE';
export const sessionCookieName = 'ghayth_session';
export const credentialsPath = () => resolve('.secrets', 'demo-credentials.json');

const lifetimeSeconds = 7_200;
const attemptWindow = 60_000;
const maxAttempts = 8;
const maxSessions = 128;
const tokenPattern = /^[a-zA-Z0-9_-]{43}$/;
const digestPattern = /^scrypt\$([a-f\d]{32})\$([a-f\d]{128})$/i;
const fakeDigest = { salt: randomBytes(16), key: randomBytes(64) };
const deriveKey = promisify(scrypt);
const accountNames: ReadonlyMap<string, Role> = new Map([
  ['agriculteur', 'AGRICULTEUR'],
  ['responsable', 'RESPONSABLE'],
]);
const loginFields = z.strictObject({
  username: z.string().trim().toLowerCase().min(1).max(64),
  password: z.string().min(1).max(256),
});
const credentialFile = z.strictObject({ AGRICULTEUR: z.string(), RESPONSABLE: z.string() });
const logoutFields = z.strictObject({});

type CredentialHashes = Readonly<Record<Role, string>>;
type Session = { role: Role; expiresAt: number };

export function roleHome(role: Role) {
  return role === 'AGRICULTEUR' ? '/signalement' : '/decision-room';
}

export function createPasswordHash(password: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(password, salt, 64).toString('hex')}`;
}

function configuredHashes(): CredentialHashes | undefined {
  const farmer = process.env.GHAYTH_FARMER_PASSWORD_HASH?.trim();
  const manager = process.env.GHAYTH_MANAGER_PASSWORD_HASH?.trim();
  if (farmer || manager) return farmer && manager ? { AGRICULTEUR: farmer, RESPONSABLE: manager } : undefined;

  try {
    return credentialFile.safeParse(JSON.parse(readFileSync(credentialsPath(), 'utf8'))).data;
  } catch {
    return undefined;
  }
}

function splitDigest(digest: string | undefined) {
  if (!digest) return undefined;
  const result = digestPattern.exec(digest);
  return result ? { salt: Buffer.from(result[1], 'hex'), key: Buffer.from(result[2], 'hex') } : undefined;
}

function sessionToken(request: Request) {
  const prefix = `${sessionCookieName}=`;
  const cookie = request.headers.get('cookie')?.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return cookie?.slice(prefix.length);
}

function sessionKey(token: string | undefined) {
  return token && tokenPattern.test(token) ? createHash('sha256').update(token).digest('hex') : undefined;
}

function setCookie(response: Response, request: Request, value: string, age: number) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  response.headers.append('Set-Cookie', `${sessionCookieName}=${value}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Strict${secure}`);
  return response;
}

function invalidCredentials(status = 401) {
  return reply({ error: 'invalid_credentials' }, status);
}

export function createAuth({ now = Date.now, credentials = configuredHashes }: {
  now?: () => number;
  credentials?: () => CredentialHashes | undefined;
} = {}) {
  const sessions = new Map<string, Session>();
  let windowStart = now();
  let failures = 0;
  let inFlight = 0;

  function sessionRole(token: string | undefined): Role | null {
    const key = sessionKey(token);
    const session = key ? sessions.get(key) : undefined;
    if (!key || !session) return null;
    if (session.expiresAt > now()) return session.role;
    sessions.delete(key);
    return null;
  }

  function revoke(request: Request) {
    const key = sessionKey(sessionToken(request));
    if (key) sessions.delete(key);
  }

  function startSession(role: Role) {
    const time = now();
    for (const [key, session] of sessions) {
      if (session.expiresAt <= time) sessions.delete(key);
    }
    const oldest = sessions.keys().next();
    if (sessions.size >= maxSessions && !oldest.done) sessions.delete(oldest.value);
    const token = randomBytes(32).toString('base64url');
    const key = createHash('sha256').update(token).digest('hex');
    sessions.set(key, { role, expiresAt: time + lifetimeSeconds * 1_000 });
    return token;
  }

  async function login(request: Request) {
    try {
      const input = loginFields.safeParse(await readRequest(request));
      if (!input.success) return invalidCredentials();
      const time = now();
      if (time - windowStart >= attemptWindow) {
        windowStart = time;
        failures = 0;
      }
      if (failures + inFlight >= maxAttempts) {
        const limited = invalidCredentials(429);
        limited.headers.set('Retry-After', String(Math.max(1, Math.ceil((windowStart + attemptWindow - time) / 1_000))));
        return limited;
      }

      inFlight++;
      try {
        const role = accountNames.get(input.data.username);
        const configured = credentials();
        const digest = splitDigest(role ? configured?.[role] : undefined);
        const { salt, key } = digest ?? fakeDigest;
        const candidateKey = (await deriveKey(input.data.password, salt, key.length)) as Buffer;
        const matches = timingSafeEqual(candidateKey, key);
        if (!matches || !role || !digest) {
          failures++;
          return invalidCredentials();
        }
        revoke(request);
        return setCookie(reply({ role, redirectTo: roleHome(role) }), request, startSession(role), lifetimeSeconds);
      } finally {
        inFlight--;
      }
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function logout(request: Request) {
    try {
      if (!logoutFields.safeParse(await readRequest(request)).success) return reply({ error: 'invalid_request' }, 400);
      revoke(request);
      return setCookie(reply({ redirectTo: '/login' }), request, '', 0);
    } catch (error) {
      return errorResponse(error);
    }
  }

  function authorize(request: Request, role: Role): Response | null {
    try {
      requireLocalRequest(request, request.method !== 'GET' && request.method !== 'HEAD');
      const current = sessionRole(sessionToken(request));
      if (!current) return reply({ error: 'authentication_required' }, 401);
      return current === role ? null : reply({ error: 'forbidden_role' }, 403);
    } catch (error) {
      return errorResponse(error);
    }
  }

  return { authorize, login, logout, sessionRole };
}

// Next bundles pages and route handlers separately. They share sessions in the local Node process.
const processState = globalThis as typeof globalThis & { ghaythDemoAuth?: ReturnType<typeof createAuth> };
export const auth = processState.ghaythDemoAuth ??= createAuth();
export const { authorize, sessionRole } = auth;
