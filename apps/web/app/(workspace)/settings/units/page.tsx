import type { Metadata } from 'next';
import { UnitsView } from './units-view';

export const metadata: Metadata = { title: 'Units of measurement · [Your Brand]' };

export default function UnitsPage() {
  return <UnitsView />;
}
