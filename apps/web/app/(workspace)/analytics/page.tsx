import type { Metadata } from 'next';
import { RequireView } from '@/components/crm/RequireView';
import { AnalyticsShell } from './analytics-shell';

export const metadata: Metadata = { title: 'Analytics · [Your Brand]' };

export default function AnalyticsPage() {
  return (
    <RequireView any={['lead', 'deal', 'quote', 'invoice']} what="sales reports">
      <AnalyticsShell />
    </RequireView>
  );
}
