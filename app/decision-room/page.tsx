import type { Metadata } from 'next';
import { DecisionRoom } from './decision-room.tsx';
import './decision-room.css';

export const metadata: Metadata = {
  title: 'GHAYTH Decision Room',
  icons: { icon: '/ghayth/ghayth-favicon.svg' },
};

export default function DecisionRoomPage() {
  return <DecisionRoom />;
}
