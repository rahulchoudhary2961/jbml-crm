'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ActiveLeadsChoice, ConvertResult, KEEP_LEADS, convertLeads, type ConvertChoice, type ConvertOutcome } from './convert-active-leads';
import { Button, Skeleton } from '@/components/ui';
import { ListSettings } from './list-settings';
import { api } from '@/lib/api';
import { hasRight, useAccess } from '@/lib/access';
import { setCrmMode, type CrmMode } from '@/lib/crm-mode';
import { useOnce } from '@/lib/use-once';
import { ErrorState } from '../../tasks/task-ui';

interface CrmSettings {
  /** CRM-30: a known client's new enquiry becomes a repeat lead (on), or goes to their open deal or lead (off). */
  repeat_sales: boolean;
  /** What happens instead while that is off. */
  repeat_scenario: 'open' | 'legacy' | 'off';
  /** CRM-32: how soon a to-do must be due to count as "planned" (due now), in minutes. */
  planned_window_minutes: number;
  /** CRM-38: work with leads (classic), or without them, where every enquiry is a deal with a contact (simple). */
  crm_mode: CrmMode;
  /** CRM-39: how many days a new quote is valid; null gives it no date. */
  quote_valid_days: number | null;
  deal_cycle_days: number | null;
  close_date_on_finish: boolean;
  default_lead_view: 'list' | 'board';
  default_deal_view: 'list' | 'board';
  default_invoice_view: 'list' | 'board';
  close_on_convert: string[];
  relative_times: boolean;
  name_format: 'first_last' | 'salutation_last' | 'last_first';
  hide_status_days: number | null;
}

/**
 * Company-wide CRM settings, like Bitrix24's "CRM settings → Other". Everyone can read them;
 * people whose role has the "CRM settings" right change them.
 */
export function CrmSettingsView() {
  const access = useAccess();
  const canEdit = hasRight(access, 'crm_settings');
  const [data, setData] = useState<CrmSettings | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [repeat, setRepeat] = useState(true);
  const [scenario, setScenario] = useState<CrmSettings['repeat_scenario']>('open');
  const [windowText, setWindowText] = useState('15');
  const [mode, setMode] = useState<CrmMode>('classic');
  const [modeSaved, setModeSaved] = useState(false);
  const [modeError, setModeError] = useState('');
  // Leads still in progress, asked about when switching to work without leads (CRM-38).
  const [activeLeads, setActiveLeads] = useState<string[]>([]);
  const [choice, setChoice] = useState<ConvertChoice>(KEEP_LEADS);
  const [done, setDone] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<ConvertOutcome | null>(null);
  const [windowSaved, setWindowSaved] = useState(false);
  const [windowError, setWindowError] = useState('');
  const [validText, setValidText] = useState('');
  const [validSaved, setValidSaved] = useState(false);
  const [validError, setValidError] = useState('');
  const [cycleText, setCycleText] = useState('');
  const [finish, setFinish] = useState(false);
  const [cycleSaved, setCycleSaved] = useState(false);
  const [cycleError, setCycleError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [busy, once] = useOnce();

  const load = useCallback(() => {
    api<CrmSettings>('/crm-settings')
      .then((d) => {
        setData(d);
        setRepeat(d.repeat_sales);
        setScenario(d.repeat_scenario ?? 'open');
        setWindowText(String(d.planned_window_minutes));
        setValidText(d.quote_valid_days ? String(d.quote_valid_days) : '');
        setMode(d.crm_mode === 'simple' ? 'simple' : 'classic');
        setCycleText(d.deal_cycle_days ? String(d.deal_cycle_days) : '');
        setFinish(Boolean(d.close_date_on_finish));
        setError(null);
      })
      .catch(setError);
  }, []);
  useEffect(() => {
    // Loading the settings when the page opens is what this effect is for.
    load();
  }, [load]);

  const save = async () => {
    setSaveError('');
    setSaved(false);
    try {
      const d = await api<CrmSettings>('/crm-settings', { method: 'PUT', body: { repeat_sales: repeat, repeat_scenario: scenario } });
      setData(d);
      setSaved(true);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save');
    }
  };

  const saveMode = async () => {
    setModeError('');
    setModeSaved(false);
    try {
      const d = await api<CrmSettings>('/crm-settings', { method: 'PUT', body: { crm_mode: mode } });
      setData(d);
      setCrmMode(d.crm_mode);
      // The mode is saved first, so no new lead arrives behind the ones being converted.
      if (d.crm_mode === 'simple' && choice.convert && activeLeads.length) {
        // Read again now: leads may have arrived while the choice was being made.
        const ids = (await api<{ ids: string[] }>('/leads/active-ids')).ids;
        setActiveLeads(ids);
        setDone(0);
        setOutcome(await convertLeads(ids, choice, setDone));
        setDone(null);
        setActiveLeads([]);
        setChoice(KEEP_LEADS);
      }
      setModeSaved(true);
    } catch (err) {
      setModeError(err instanceof Error ? err.message : 'Could not save');
    }
  };

  const askAboutLeads = async () => {
    setChoice(KEEP_LEADS);
    if (data?.crm_mode === 'simple') return;
    try {
      setActiveLeads((await api<{ ids: string[] }>('/leads/active-ids')).ids);
    } catch (err) {
      setActiveLeads([]);
      setModeError(err instanceof Error ? err.message : 'Could not count the leads in progress');
    }
  };

  const saveWindow = async () => {
    setWindowError('');
    setWindowSaved(false);
    const minutes = Number(windowText);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return setWindowError('Enter a whole number of minutes from 1 to 1440.');
    try {
      const d = await api<CrmSettings>('/crm-settings', { method: 'PUT', body: { planned_window_minutes: minutes } });
      setData(d);
      setWindowText(String(d.planned_window_minutes));
      setWindowSaved(true);
    } catch (err) {
      setWindowError(err instanceof Error ? err.message : 'Could not save');
    }
  };

  const saveValid = async () => {
    setValidError('');
    setValidSaved(false);
    const days = validText === '' ? null : Number(validText);
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) return setValidError('Enter a whole number of days from 1 to 365, or leave it empty.');
    try {
      const d = await api<CrmSettings>('/crm-settings', { method: 'PUT', body: { quote_valid_days: days } });
      setData(d);
      setValidText(d.quote_valid_days ? String(d.quote_valid_days) : '');
      setValidSaved(true);
    } catch (err) {
      setValidError(err instanceof Error ? err.message : 'Could not save');
    }
  };

  const saveCycle = async () => {
    setCycleError('');
    setCycleSaved(false);
    const days = cycleText === '' ? null : Number(cycleText);
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 730)) return setCycleError('Enter a whole number of days from 1 to 730, or leave it empty.');
    try {
      const d = await api<CrmSettings>('/crm-settings', { method: 'PUT', body: { deal_cycle_days: days, close_date_on_finish: finish } });
      setData(d);
      setCycleText(d.deal_cycle_days ? String(d.deal_cycle_days) : '');
      setFinish(d.close_date_on_finish);
      setCycleSaved(true);
    } catch (err) {
      setCycleError(err instanceof Error ? err.message : 'Could not save');
    }
  };

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">
          ← Settings
        </Link>
        <h1 className="text-3xl font-semibold">CRM settings</h1>
        <p className="text-base text-ink-500">How the CRM treats clients who come back, what its counters count, and how long new quotes are valid.</p>
        <Link href="/automation?entity=hours" className="text-sm text-primary hover:underline">
          Working hours and days off
        </Link>
      </div>

      {data && !error && (
        <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4" aria-labelledby="mode-title">
          <h2 id="mode-title" className="text-lg font-semibold">
            How you work with new enquiries
          </h2>
          <fieldset className="flex flex-col gap-2" disabled={!canEdit}>
            <legend className="sr-only">CRM mode</legend>
            <label className="flex items-start gap-2 text-base">
              <input type="radio" name="crm-mode" className="mt-1" checked={mode === 'classic'} onChange={() => { setMode('classic'); setModeSaved(false); setOutcome(null); }} />
              <span>
                <span className="font-medium">With leads</span> (classic)
                <span className="block text-sm text-ink-500">An enquiry first becomes a lead. You qualify it, then convert it into a contact, a company and a deal.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-base">
              <input type="radio" name="crm-mode" className="mt-1" checked={mode === 'simple'} onChange={() => { setMode('simple'); setModeSaved(false); setOutcome(null); void askAboutLeads(); }} />
              <span>
                <span className="font-medium">Without leads</span> (simple)
                <span className="block text-sm text-ink-500">
                  Every enquiry becomes a deal with a contact straight away, in your default pipeline. The Leads page is hidden and new leads cannot be added. Leads you already have are kept, and come back if you switch again.
                </span>
              </span>
            </label>
          </fieldset>
          {!canEdit && <p className="text-sm text-ink-500">Only people whose role can change CRM settings can change this. Ask the owner or an admin.</p>}
          {canEdit && mode === 'simple' && data.crm_mode !== 'simple' && activeLeads.length > 0 && <ActiveLeadsChoice count={activeLeads.length} choice={choice} onChange={setChoice} />}
          {done !== null && (
            <p role="status" className="text-sm text-ink-700">
              Converting leads… {done} of {activeLeads.length}. Keep this page open.
            </p>
          )}
          {outcome && <ConvertResult outcome={outcome} />}
          {modeError && (
            <p role="alert" className="text-sm text-danger-text">
              {modeError}
            </p>
          )}
          {modeSaved && (
            <p role="status" className="text-sm text-success-strong">
              Saved. New enquiries follow this from now on.
            </p>
          )}
          {canEdit && (
            <div>
              <Button variant="primary" disabled={busy || mode === data.crm_mode} onClick={() => void once(saveMode)}>
                {busy ? 'Saving…' : 'Save'}
              </Button>
            </div>
          )}
        </section>
      )}
      {error ? (
        <ErrorState error={error} onRetry={load} what="settings" />
      ) : !data ? (
        <div role="status" aria-label="Loading settings" className="flex flex-col gap-2">
          <Skeleton className="h-6 w-64" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4" aria-labelledby="repeat-title">
          <h2 id="repeat-title" className="text-lg font-semibold">
            Repeat sales
          </h2>
          <fieldset className="flex flex-col gap-2" disabled={!canEdit}>
            <legend className="sr-only">When a known client sends a new enquiry</legend>
            <label className="flex items-start gap-2 text-base">
              <input type="radio" name="repeat" className="mt-1" checked={repeat} onChange={() => { setRepeat(true); setSaved(false); }} />
              <span>
                <span className="font-medium">Create a repeat lead</span> (recommended)
                <span className="block text-sm text-ink-500">
                  A web-form enquiry from a phone number or email that a contact already has becomes a new lead linked to that contact and their company. It converts into a deal for them.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-base">
              <input type="radio" name="repeat" className="mt-1" checked={!repeat && scenario === 'open'} onChange={() => { setRepeat(false); setScenario('open'); setSaved(false); }} />
              <span>
                <span className="font-medium">Add it to what is already open</span>
                <span className="block text-sm text-ink-500">
                  The enquiry goes on the client&apos;s open deal, or else their open lead, and its owner is told. When nothing is open, an ordinary new lead is made.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-base">
              <input type="radio" name="repeat" className="mt-1" checked={!repeat && scenario === 'legacy'} disabled={data.crm_mode === 'simple'} onChange={() => { setRepeat(false); setScenario('legacy'); setSaved(false); }} />
              <span>
                <span className="font-medium">Go by the previous lead</span>
                <span className="block text-sm text-ink-500">
                  If it was converted, the enquiry goes on the contact or company made from it. If it was lost, the enquiry goes on that same lead. A lead still in work takes the enquiry too.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-base">
              <input type="radio" name="repeat" className="mt-1" checked={!repeat && scenario === 'off'} disabled={data.crm_mode === 'simple'} onChange={() => { setRepeat(false); setScenario('off'); setSaved(false); }} />
              <span>
                <span className="font-medium">Go by the client&apos;s deals</span>
                <span className="block text-sm text-ink-500">
                  The enquiry goes on the client&apos;s active deal. When all their deals are finished, it goes on the contact or company only. After a lost lead, a new lead is made that is not marked as repeat.
                </span>
              </span>
            </label>
            {data.crm_mode === 'simple' && <p className="text-sm text-ink-500">The last two are about leads, so they need the CRM mode with leads.</p>}
          </fieldset>
          <p className="text-sm text-ink-500">
            Deals are labelled either way: a <strong>repeat deal</strong> when the client has already won a deal with you, a <strong>repeat enquiry</strong> when it came from a repeat lead before any win.
          </p>
          {!canEdit && <p className="text-sm text-ink-500">Only people whose role can change CRM settings can change this. Ask the owner or an admin.</p>}
          {saveError && (
            <p role="alert" className="text-sm text-danger-text">
              {saveError}
            </p>
          )}
          {saved && (
            <p role="status" className="text-sm text-success-strong">
              Saved. New enquiries follow this from now on.
            </p>
          )}
          {canEdit && (
            <div>
              <Button variant="primary" disabled={busy || (repeat === data.repeat_sales && scenario === (data.repeat_scenario ?? 'open'))} onClick={() => void once(save)}>
                {busy ? 'Saving…' : 'Save'}
              </Button>
            </div>
          )}
        </section>
      )}
      {data && !error && (
        <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4" aria-labelledby="window-title">
          <h2 id="window-title" className="text-lg font-semibold">
            Planned counter
          </h2>
          <p className="text-base text-ink-500">
            The Planned chip on leads and deals counts records with a to-do that is overdue or due within this many minutes. The Incoming chip counts records with something that arrived and has not been dealt with.
          </p>
          <label className="flex max-w-xs flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">Due within (minutes)</span>
            <input
              inputMode="numeric"
              className="h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring disabled:bg-surface-subtle"
              value={windowText}
              disabled={!canEdit}
              onChange={(e) => {
                setWindowText(e.target.value.replace(/[^0-9]/g, ''));
                setWindowSaved(false);
              }}
            />
          </label>
          {windowError && (
            <p role="alert" className="text-sm text-danger-text">
              {windowError}
            </p>
          )}
          {windowSaved && (
            <p role="status" className="text-sm text-success-strong">
              Saved. The counters use it from now on.
            </p>
          )}
          {canEdit && (
            <div>
              <Button variant="primary" disabled={busy || Number(windowText) === data.planned_window_minutes} onClick={() => void once(saveWindow)}>
                {busy ? 'Saving…' : 'Save'}
              </Button>
            </div>
          )}
        </section>
      )}
      {data && !error && <ListSettings data={data} canEdit={canEdit} onSaved={(patch) => setData({ ...data, ...patch })} />}
      {data && !error && (
        <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4" aria-labelledby="cycle-title">
          <h2 id="cycle-title" className="text-lg font-semibold">
            Deal close dates
          </h2>
          <p className="text-base text-ink-500">
            A new deal with no expected close date gets one this many days from today. Leave it empty for no date.
          </p>
          <label className="flex max-w-xs flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">A deal usually closes in (days)</span>
            <input
              inputMode="numeric"
              className="h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring disabled:bg-surface-subtle"
              placeholder="No date"
              value={cycleText}
              disabled={!canEdit}
              onChange={(e) => {
                setCycleText(e.target.value.replace(/[^0-9]/g, ''));
                setCycleSaved(false);
              }}
            />
          </label>
          <label className="flex items-start gap-2 text-base">
            <input
              type="checkbox"
              className="mt-1"
              checked={finish}
              disabled={!canEdit}
              onChange={(e) => {
                setFinish(e.target.checked);
                setCycleSaved(false);
              }}
            />
            When a deal is won or lost, set its close date to that day
          </label>
          {!canEdit && <p className="text-sm text-ink-500">Only people whose role can change CRM settings can change this. Ask the owner or an admin.</p>}
          {cycleError && (
            <p role="alert" className="text-sm text-danger-text">
              {cycleError}
            </p>
          )}
          {cycleSaved && (
            <p role="status" className="text-sm text-success-strong">
              Saved. Deals you already have keep their date.
            </p>
          )}
          {canEdit && (
            <div>
              <Button variant="primary" disabled={busy || (cycleText === (data.deal_cycle_days ? String(data.deal_cycle_days) : '') && finish === data.close_date_on_finish)} onClick={() => void once(saveCycle)}>
                {busy ? 'Saving…' : 'Save'}
              </Button>
            </div>
          )}
        </section>
      )}
      {data && !error && (
        <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4" aria-labelledby="valid-title">
          <h2 id="valid-title" className="text-lg font-semibold">
            Quotes
          </h2>
          <p className="text-base text-ink-500">
            Every new quote gets a “Valid until” date this many days after its own date. You can still change or clear it on the quote. Leave this empty for no date.
          </p>
          <label className="flex max-w-xs flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">New quotes are valid for (days)</span>
            <input
              inputMode="numeric"
              className="h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring disabled:bg-surface-subtle"
              placeholder="No date"
              value={validText}
              disabled={!canEdit}
              onChange={(e) => {
                setValidText(e.target.value.replace(/[^0-9]/g, ''));
                setValidSaved(false);
              }}
            />
          </label>
          {!canEdit && <p className="text-sm text-ink-500">Only people whose role can change CRM settings can change this. Ask the owner or an admin.</p>}
          {validError && (
            <p role="alert" className="text-sm text-danger-text">
              {validError}
            </p>
          )}
          {validSaved && (
            <p role="status" className="text-sm text-success-strong">
              Saved. New quotes follow this from now on. Quotes you already have keep their date.
            </p>
          )}
          {canEdit && (
            <div>
              <Button variant="primary" disabled={busy || validText === (data.quote_valid_days ? String(data.quote_valid_days) : '')} onClick={() => void once(saveValid)}>
                {busy ? 'Saving…' : 'Save'}
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
