import type { Metadata } from 'next';
import { TypesView } from './types-view';

export const metadata: Metadata = { title: 'Record types · [Your Brand]' };

export default function RecordTypesPage() {
  return <TypesView />;
}
