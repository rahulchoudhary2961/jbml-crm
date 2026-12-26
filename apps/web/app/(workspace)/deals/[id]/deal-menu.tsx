'use client';

import { useState } from 'react';
import { PersonalLinkDialog } from '@/components/forms/PersonalLinkDialog';
import { RowMenu, type RowAction } from '@/components/crm/RowMenu';
import { confirmAction } from '@/components/ui';
import { hasRight, useAccess } from '@/lib/access';
import { api } from '@/lib/api';

/** What else can be done from a deal's page (the "⋯" next to Won and Lost). Nothing here changes the deal itself. */
export function DealMenu({ deal, onNotice }: { deal: { id: string; name: string }; onNotice: (text: string) => void }) {
  const access = useAccess();
  const [linking, setLinking] = useState(false);
  const addToExceptions = async () => {
    if (!(await confirmAction('Add the phone numbers and emails of this deal’s contact and company to the exceptions? Calls and emails from them will not open new leads or deals. The deal and the contact stay as they are.'))) return;
    try {
      const r = await api<{ added: number; already_listed: number; rejected: { line: string; reason: string }[] }>(`/crm-exceptions/from-deal/${deal.id}`, { method: 'POST' });
      const refused = r.rejected.length ? ` Not added: ${r.rejected.map((x) => `${x.line} (${x.reason.toLowerCase()})`).join(', ')}.` : '';
      onNotice(`${r.added} added to the exceptions${r.already_listed ? `, ${r.already_listed} already there` : ''}.${refused}`);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Could not add to the exceptions.');
    }
  };
  // Shown only once the rights are known: an entry that disappears again would be worse than one that comes late.
  const actions: RowAction[] = access ? [{ label: 'Personal form link', onSelect: () => setLinking(true) }] : [];
  if (access && hasRight(access, 'exceptions')) actions.push({ label: 'Add to exceptions', onSelect: () => void addToExceptions() });
  return (
    <>
      {actions.length > 0 && <RowMenu name={deal.name} actions={actions} />}
      {linking && <PersonalLinkDialog dealId={deal.id} onClose={() => setLinking(false)} />}
    </>
  );
}
