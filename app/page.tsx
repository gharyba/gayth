import { redirect } from 'next/navigation';
import { roleHome } from '../src/server/auth.ts';
import { currentPageRole } from '../src/server/page-session.ts';

export const runtime = 'nodejs';

export default async function Home() {
  const role = await currentPageRole();
  redirect(role ? roleHome(role) : '/login');
}
