'use client';

import { createContext, useContext, useMemo } from 'react';
import { stageTone } from '@/components/crm/StageColor';

/** A company's lead stage (CRM-24). Each company names its own; "new" and "converted" are fixed. */
export interface LeadStage {
  code: string;
  name: string;
  position: number;
  /** open: being worked. won: converted. lost: closed without a deal, and needs a reason. */
  semantic: 'open' | 'won' | 'lost';
  required_fields: string[];
  is_system: boolean;
  /** A chip colour chosen for the stage (CRM-27); null follows the kind of stage. */
  color?: string | null;
  lead_count?: number;
}

/** Lead fields a stage may require, as they read in messages. Matches the API's list. */
export const REQUIRABLE: Record<string, string> = {
  phone: 'phone number',
  email: 'email',
  source: 'source',
  company_name: 'company',
  title: 'designation',
  city: 'city',
  gstin: 'GSTIN',
  expected_value: 'expected value',
  owner_id: 'owner',
};

export type StageTone = 'info' | 'warning' | 'success' | 'neutral' | 'ai' | 'danger' | 'amber';

const StagesContext = createContext<LeadStage[]>([]);
export const StagesProvider = StagesContext.Provider;

/** The company's stages, with names and colours looked up by stage code. */
export function useStages() {
  const stages = useContext(StagesContext);
  return useMemo(() => {
    const byCode = new Map(stages.map((s) => [s.code, s]));
    const open = stages.filter((s) => s.semantic === 'open');
    return {
      stages,
      byCode,
      /** Stages a person can move a lead to by hand: everything but "converted". */
      manual: stages.filter((s) => s.code !== 'converted'),
      name: (code: string) => byCode.get(code)?.name ?? code,
      tone: (code: string): StageTone => {
        const s = byCode.get(code);
        if (!s) return 'neutral';
        const derived: StageTone = s.semantic === 'won' ? 'ai' : s.semantic === 'lost' ? 'neutral' : s === open[0] ? 'info' : s === open[open.length - 1] ? 'success' : 'warning';
        return stageTone(s.color, derived) as StageTone;
      },
    };
  }, [stages]);
}

/** Required fields of a stage that the lead leaves empty, the same test the API makes. */
export function missingFields(stage: LeadStage, lead: object): string[] {
  const l = lead as Record<string, unknown>;
  return stage.required_fields.filter((f) => l[f] === null || l[f] === undefined || String(l[f]).trim() === '' || (f === 'expected_value' && !Number(l[f])));
}
