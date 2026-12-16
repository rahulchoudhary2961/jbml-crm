import type { Metadata } from 'next';
import { LayoutsView } from './layouts-view';

export const metadata: Metadata = { title: 'Form layouts · [Your Brand]' };

export default function FormLayoutsPage() {
  return <LayoutsView />;
}
