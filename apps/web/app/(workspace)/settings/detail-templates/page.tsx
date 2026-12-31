import type { Metadata } from 'next';
import { DetailTemplatesView } from './detail-templates-view';

export const metadata: Metadata = { title: 'Detail templates · [Your Brand]' };

export default function DetailTemplatesPage() {
  return <DetailTemplatesView />;
}
