import type { Metadata } from 'next';
import { loadReportContext } from '../../src/server/report-http.ts';
import { FarmerForm } from './farmer-form.tsx';
import './farmer.css';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const metadata: Metadata = {
  title: 'Signaler une observation | GHAYTH',
  icons: { icon: '/ghayth/ghayth-favicon.svg' },
};

export default function SignalementPage() {
  return <FarmerForm {...loadReportContext()} />;
}
