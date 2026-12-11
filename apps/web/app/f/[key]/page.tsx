import type { Metadata } from 'next';
import { PublicForm } from './public-form';

export const metadata: Metadata = { title: 'Get in touch' };

export default async function PublicFormPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return <PublicForm formKey={key} />;
}
