import type { Metadata } from 'next';
import { RolesView } from './roles-view';

export const metadata: Metadata = { title: 'Roles and permissions · [Your Brand]' };

export default function RolesPage() {
  return <RolesView />;
}
