import type { Metadata } from 'next';
import { LeadsView } from './leads-view';

export const metadata: Metadata = { title: 'Leads · [Your Brand]' };

export default function LeadsPage() {
  return <LeadsView />;
}
