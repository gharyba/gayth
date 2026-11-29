import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAuth, sessionCookieName } from '../src/server/auth.ts';

const origin = 'http://localhost:3000';
const passwords = { farmer: randomBytes(18).toString('base64url'), manager: randomBytes(18).toString('base64url') };
function passwordHash(password: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(password, salt, 64).toString('hex')}`;
}
const credentials = () => ({ AGRICULTEUR: passwordHash(passwords.farmer), RESPONSABLE: passwordHash(passwords.manager) });
const saved = credentials();

function request(path: string, body?: unknown, options: { cookie?: string; host?: string; origin?: string } = {}) {
  const host = options.host ?? origin;
  const headers = new Headers(options.cookie ? { cookie: options.cookie } : undefined);
  if (body === undefined) return new Request(`${host}${path}`, { headers });
  headers.set('content-type', 'application/json');
  headers.set('origin', options.origin ?? host);
  return new Request(`${host}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
}

function logIn(service: ReturnType<typeof createAuth>, account: 'agriculteur' | 'responsable', options?: Parameters<typeof request>[2]) {
  const password = account === 'agriculteur' ? passwords.farmer : passwords.manager;
  return service.login(request('/api/auth/login', { username: account, password }, options));
}

function cookieFrom(response: Response) {
  const header = response.headers.get('set-cookie');
  assert.ok(header);
  const cookie = header.split(';', 1)[0];
  assert.match(cookie, new RegExp(`^${sessionCookieName}=[a-zA-Z0-9_-]{43}$`));
  return { header, cookie, token: cookie.slice(sessionCookieName.length + 1) };
}

test('local login selects the configured role and applies secure cookie attributes', async () => {
  const auth = createAuth({ credentials: () => saved });
  const farmer = await logIn(auth, 'agriculteur');
  assert.equal(farmer.status, 200);
  assert.equal(farmer.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await farmer.json(), { role: 'AGRICULTEUR', redirectTo: '/signalement' });
  const { header, cookie, token } = cookieFrom(farmer);
  assert.match(header, /; Path=\//);
  assert.match(header, /; HttpOnly/);
  assert.match(header, /; SameSite=Strict/);
  assert.match(header, /; Max-Age=7200/);
  assert.doesNotMatch(header, /; Secure/);
  assert.equal(auth.sessionRole(token), 'AGRICULTEUR');
  assert.equal(auth.authorize(request('/api/reports', {}, { cookie }), 'AGRICULTEUR'), null);
  assert.equal(auth.authorize(request('/api/decision-room'), 'RESPONSABLE')?.status, 401);
  assert.equal(auth.authorize(request('/api/decision-room', undefined, { cookie }), 'RESPONSABLE')?.status, 403);
  assert.equal(auth.authorize(request('/api/reports', {}, { cookie, origin: 'http://example.test' }), 'AGRICULTEUR')?.status, 403);

  const manager = await logIn(auth, 'responsable', { host: 'https://localhost:3000' });
  assert.equal(manager.status, 200);
  assert.deepEqual(await manager.json(), { role: 'RESPONSABLE', redirectTo: '/decision-room' });
  const secure = cookieFrom(manager);
  assert.match(secure.header, /; Secure/);
  assert.equal(auth.authorize(request('/api/decision-room', undefined, { cookie: secure.cookie }), 'RESPONSABLE'), null);
  assert.equal(auth.authorize(request('/api/reports', {}, { cookie: secure.cookie }), 'AGRICULTEUR')?.status, 403);
});

test('unknown and incorrect credentials produce the same error and failed attempts are limited', async () => {
  let now = 60_000;
  const auth = createAuth({ credentials: () => saved, now: () => now });
  const wrongPassword = randomBytes(18).toString('base64url');
  for (let i = 0; i < 8; i++) {
    const response = await auth.login(request('/api/auth/login', { username: i % 2 === 0 ? 'agriculteur' : 'unrecognized', password: wrongPassword }));
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.deepEqual(await response.json(), { error: 'invalid_credentials' });
  }
  const blocked = await logIn(auth, 'agriculteur');
  assert.equal(blocked.status, 429);
  assert.deepEqual(await blocked.json(), { error: 'invalid_credentials' });
  assert.equal(blocked.headers.get('retry-after'), '60');
  now += 60_000;
  assert.equal((await logIn(auth, 'agriculteur')).status, 200);
});

test('logout revokes copied sessions and the server rejects a session at its expiry', async () => {
  let now = 60_000;
  const auth = createAuth({ credentials: () => saved, now: () => now });
  const farmer = cookieFrom(await logIn(auth, 'agriculteur'));
  const denied = await auth.logout(request('/api/auth/logout', {}, { cookie: farmer.cookie, origin: 'http://example.test' }));
  assert.equal(denied.status, 403);
  assert.equal(auth.sessionRole(farmer.token), 'AGRICULTEUR');
  const signedOut = await auth.logout(request('/api/auth/logout', {}, { cookie: farmer.cookie }));
  assert.equal(signedOut.status, 200);
  assert.deepEqual(await signedOut.json(), { redirectTo: '/login' });
  assert.match(signedOut.headers.get('set-cookie') ?? '', /; Max-Age=0/);
  assert.equal(auth.sessionRole(farmer.token), null);
  assert.equal(auth.authorize(request('/api/reports', {}, { cookie: farmer.cookie }), 'AGRICULTEUR')?.status, 401);

  const manager = cookieFrom(await logIn(auth, 'responsable'));
  now += 7_199_999;
  assert.equal(auth.sessionRole(manager.token), 'RESPONSABLE');
  now++;
  assert.equal(auth.sessionRole(manager.token), null);
  assert.equal(auth.authorize(request('/api/decision-room', undefined, { cookie: manager.cookie }), 'RESPONSABLE')?.status, 401);
});

test('replacing a session revokes its original token', async () => {
  const auth = createAuth({ credentials: () => saved });
  const first = cookieFrom(await logIn(auth, 'agriculteur'));
  const second = cookieFrom(await logIn(auth, 'responsable', { cookie: first.cookie }));
  assert.notEqual(first.token, second.token);
  assert.equal(auth.sessionRole(first.token), null);
  assert.equal(auth.sessionRole(second.token), 'RESPONSABLE');
});

test('account setup saves hashes and refuses to overwrite existing credentials', (context) => {
  const workspace = mkdtempSync(join(tmpdir(), 'ghayth-accounts-'));
  const folder = join(workspace, '.secrets');
  const file = join(folder, 'demo-credentials.json');
  context.after(() => {
    if (existsSync(file)) unlinkSync(file);
    if (existsSync(folder)) rmdirSync(folder);
    rmdirSync(workspace);
  });
  const script = fileURLToPath(new URL('./setup-demo-auth.ts', import.meta.url));
  const run = () => spawnSync(process.execPath, [script], { cwd: workspace, encoding: 'utf8' });
  const first = run();
  assert.equal(first.status, 0);
  const output = first.stdout;
  const generatedFarmer = /^agriculteur +([a-zA-Z0-9_-]{24})\r?$/m.exec(output)?.[1];
  const generatedManager = /^responsable +([a-zA-Z0-9_-]{24})\r?$/m.exec(output)?.[1];
  assert.ok(generatedFarmer && generatedManager && generatedFarmer !== generatedManager);
  const persisted = readFileSync(file, 'utf8');
  assert.ok(!persisted.includes(generatedFarmer) && !persisted.includes(generatedManager));

  const hashes = JSON.parse(persisted);
  for (const [role, password] of [['AGRICULTEUR', generatedFarmer], ['RESPONSABLE', generatedManager]]) {
    const [, salt, digest] = hashes[role].split('$');
    assert.ok(scryptSync(password, Buffer.from(salt, 'hex'), 64).toString('hex') === digest);
  }
  const repeat = run();
  assert.equal(repeat.status, 1);
  assert.equal(repeat.stdout, '');
  assert.ok(readFileSync(file, 'utf8') === persisted);
});
