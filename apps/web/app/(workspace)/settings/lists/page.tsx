import type { Metadata } from 'next';
import { ListsView } from './lists-view';

export const metadata: Metadata = { title: 'Dropdown lists · [Your Brand]' };

export default function ListsPage() {
  return <ListsView />;
}
