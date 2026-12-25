'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { activePeople, type Person } from '@/lib/tasks';

/** "Asha Rao or Ravi Shah": who can change what a person may see. The PRD's "no access" state names them; until they load, "the owner or an admin". */
export function AskAdmin() {
  const [names, setNames] = useState('');
  useEffect(() => {
    let live = true;
    api<{ people: Person[] }>('/people')
      .then((d) => {
        const admins = activePeople(d.people).filter((p) => p.role === 'owner' || p.role === 'admin');
        admins.sort((a, b) => Number(b.role === 'owner') - Number(a.role === 'owner'));
        if (live) setNames(admins.slice(0, 3).map((p) => p.name).join(' or '));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return <>{names || 'the owner or an admin'}</>;
}
