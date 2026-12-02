import type { Metadata } from 'next';
import { MessengerView } from './messenger-view';

export const metadata: Metadata = { title: 'Messenger · [Your Brand]' };

export default function MessengerPage() {
  return <MessengerView />;
}
