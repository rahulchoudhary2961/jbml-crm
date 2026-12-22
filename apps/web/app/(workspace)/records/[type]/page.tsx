import type { Metadata } from 'next';
import { RecordsView } from './records-view';

export const metadata: Metadata = { title: 'Records · [Your Brand]' };

/** The list and board of one of the company's own record types (CRM-47). */
export default async function RecordsPage({ params }: { params: Promise<{ type: string }> }) {
  const { type } = await params;
  return <RecordsView typeId={type} />;
}
