import type { Metadata } from 'next';
import { CatalogView } from './catalog-view';

export const metadata: Metadata = { title: 'Catalog · [Your Brand]' };

export default function CatalogPage() {
  return <CatalogView />;
}
