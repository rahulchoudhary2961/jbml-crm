import type { Metadata } from 'next';
import { FieldsView } from './fields-view';

export const metadata: Metadata = { title: 'Custom fields · [Your Brand]' };

export default function CustomFieldsPage() {
  return <FieldsView />;
}
