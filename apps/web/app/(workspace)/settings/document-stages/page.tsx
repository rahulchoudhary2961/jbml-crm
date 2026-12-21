import type { Metadata } from 'next';
import { DocumentStagesView } from './stages-view';

export const metadata: Metadata = { title: 'Quote and invoice stages · [Your Brand]' };

export default function DocumentStagesPage() {
  return <DocumentStagesView />;
}
