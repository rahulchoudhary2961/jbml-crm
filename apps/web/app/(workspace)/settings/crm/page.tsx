import type { Metadata } from 'next';
import { CrmSettingsView } from './crm-settings-view';

export const metadata: Metadata = { title: 'CRM settings · [Your Brand]' };

export default function CrmSettingsPage() {
  return <CrmSettingsView />;
}
