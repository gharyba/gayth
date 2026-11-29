import type { Metadata } from 'next';
import { requirePageRole } from '../../src/server/page-session.ts';
import { loadReportContext } from '../../src/server/report-http.ts';
import { FarmerForm } from './farmer-form.tsx';
import './farmer.css';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const metadata: Metadata = {
  title: 'Signaler une observation | GHAYTH',
  icons: { icon: '/ghayth/ghayth-favicon.svg' },
};

export default async function SignalementPage() {
  await requirePageRole('AGRICULTEUR');
  return <FarmerForm {...loadReportContext()} />;
}
