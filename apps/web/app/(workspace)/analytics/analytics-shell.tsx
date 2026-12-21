'use client';

import { useEffect, useState } from 'react';
import { Tabs } from '@/components/ui';
import { api } from '@/lib/api';
import type { Pipeline } from '@/lib/deals';
import type { Person } from '@/lib/tasks';
import { AnalyticsView } from './analytics-view';
import { FunnelsTab } from './funnels-tab';
import { PeopleTab } from './people-tab';
import { PlanTab } from './plan-tab';
import { SchedulesTab } from './schedules-tab';

const TABS = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'funnels', label: 'Funnels' },
  { id: 'people', label: 'Per person' },
  { id: 'plan', label: 'Sales plan' },
  { id: 'schedules', label: 'Scheduled emails' },
];

/** Analytics: the sales dashboard and the reports of CRM-43, as tabs on one page. The tab is kept in the address (#funnels). */
export function AnalyticsShell() {
  const [tab, setTab] = useState('dashboard');
  const [people, setPeople] = useState<Person[]>([]);
  const [me, setMe] = useState<string | null>(null);
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);

  useEffect(() => {
    const fromHash = window.location.hash.slice(1);
    // The address is only known in the browser, so the tab is read after the first render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (TABS.some((t) => t.id === fromHash)) setTab(fromHash);
    api<{ people: Person[]; me: string }>('/people').then((d) => { setPeople(d.people); setMe(d.me); }).catch(() => {});
    api<Pipeline[]>('/deals/pipelines').then(setPipelines).catch(() => {});
  }, []);

  const choose = (id: string) => {
    setTab(id);
    window.history.replaceState(null, '', `#${id}`);
  };

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      {tab !== 'dashboard' && (
        <div>
          <h1 className="text-3xl font-semibold">Analytics</h1>
        </div>
      )}
      <Tabs tabs={TABS} value={tab} onChange={choose} label="Analytics sections" idPrefix="an" />
      <div role="tabpanel" aria-labelledby={`an-${tab}`}>
        {tab === 'dashboard' && <AnalyticsView />}
        {tab === 'funnels' && <FunnelsTab people={people} pipelines={pipelines} />}
        {tab === 'people' && <PeopleTab people={people} />}
        {tab === 'plan' && <PlanTab people={people} />}
        {tab === 'schedules' && <SchedulesTab people={people} pipelines={pipelines} me={me} />}
      </div>
    </div>
  );
}
