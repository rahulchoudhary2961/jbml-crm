import type { Metadata } from 'next';
import { DealPage } from './deal-page';

export const metadata: Metadata = { title: 'Deal · [Your Brand]' };

export default async function DealRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <DealPage id={id} />;
}
