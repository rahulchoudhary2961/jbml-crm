import type { Metadata } from 'next';
import { ExceptionsView } from './exceptions-view';

export const metadata: Metadata = { title: 'Exceptions · [Your Brand]' };

export default function ExceptionsPage() {
  return <ExceptionsView />;
}
