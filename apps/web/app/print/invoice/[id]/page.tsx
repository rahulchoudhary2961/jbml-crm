import type { Metadata } from 'next';
import { PrintInvoice } from './print-invoice';

export const metadata: Metadata = { title: 'Invoice' };

export default async function PrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PrintInvoice id={id} />;
}
