import type { Metadata } from 'next';
import { TemplatesView } from './templates-view';

export const metadata: Metadata = { title: 'Email templates · [Your Brand]' };

export default function EmailTemplatesPage() {
  return <TemplatesView />;
}
