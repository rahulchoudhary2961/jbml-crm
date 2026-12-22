import type { Metadata } from 'next';
import { ItemPage } from './item-page';

export const metadata: Metadata = { title: 'Item · [Your Brand]' };

/** One item of a company's own record type (CRM-47). */
export default async function ItemRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ItemPage id={id} />;
}
