import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { roleHome, sessionCookieName, sessionRole, type Role } from './auth.ts';

export async function currentPageRole() {
  return sessionRole((await cookies()).get(sessionCookieName)?.value);
}

export async function requirePageRole(expected: Role) {
  const role = await currentPageRole();
  if (role !== expected) redirect(role ? roleHome(role) : '/login');
}
