import type { Metadata } from 'next';
import { DocumentTemplatesView } from './documents-view';

export const metadata: Metadata = { title: 'Document templates · [Your Brand]' };

export default function DocumentTemplatesPage() {
  return <DocumentTemplatesView />;
}
