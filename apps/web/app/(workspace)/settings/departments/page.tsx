import type { Metadata } from 'next';
import { DepartmentsView } from './departments-view';

export const metadata: Metadata = { title: 'Departments · [Your Brand]' };

export default function Page() {
  return <DepartmentsView />;
}
