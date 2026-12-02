import type { Metadata } from 'next';
import { ContactsView } from './contacts-view';

export const metadata: Metadata = { title: 'Contacts · [Your Brand]' };

export default function ContactsPage() {
  return <ContactsView />;
}
