import type { Metadata } from 'next';
import { InvoicesView } from './invoices-view';

export const metadata: Metadata = { title: 'Quotes & invoices · [Your Brand]' };

export default function InvoicesPage() {
  return <InvoicesView />;
}
