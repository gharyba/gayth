import type { Metadata } from 'next';
import { requirePageRole } from '../../src/server/page-session.ts';
import { DecisionRoom } from './decision-room.tsx';
import './decision-room.css';

export const runtime = 'nodejs';
export const metadata: Metadata = {
  title: 'GHAYTH Decision Room',
  icons: { icon: '/ghayth/ghayth-favicon.svg' },
};

export default async function DecisionRoomPage() {
  await requirePageRole('RESPONSABLE');
  return <DecisionRoom />;
}
