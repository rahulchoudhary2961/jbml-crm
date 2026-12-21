import type { Metadata } from 'next';
import { FormsView } from './forms-view';

export const metadata: Metadata = { title: 'Web forms · [Your Brand]' };

export default function FormsPage() {
  return <FormsView />;
}
