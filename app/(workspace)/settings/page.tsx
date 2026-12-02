import { redirect } from 'next/navigation';

// Billing is the only settings page built so far (ADM-15); other settings pages come later.
export default function SettingsPage() {
  redirect('/settings/billing');
}
