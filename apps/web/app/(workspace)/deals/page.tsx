import type { Metadata } from 'next';
import { RequireView } from '@/components/crm/RequireView';
import { DealsView } from './deals-view';

export const metadata: Metadata = { title: 'Deals · [Your Brand]' };

export default function DealsPage() {
  return (
    <RequireView any={['deal']} what="deals">
      <DealsView />
    </RequireView>
  );
}
