/**
 * Focus (CRM-32, migrations 042 and 184): since when a record needs someone, as SQL: a new incoming item or a comment by someone else
 * (attention_at), or a to-do whose time has come. Lists and board columns that nobody sorted put these first, the
 * latest on top. A to-do counts from the moment it came into focus (its deadline less the company's window), not from a time still to come.
 */
export function focusSql(alias: string, kind: 'lead' | 'deal' | 'invoice' | 'item'): string {
  // Leads and deals keep their open deadlines on the row (045); the others have too few to-dos to need that.
  const first = kind === 'lead' || kind === 'deal' ? `${alias}.todo_deadlines[1]` : `(SELECT min(fa.deadline) FROM crm_activities fa WHERE fa.${kind}_id = ${alias}.id AND fa.completed_at IS NULL AND fa.kind <> 'incoming')`;
  return `GREATEST(${alias}.attention_at, (SELECT fx.at - (SELECT crm_focus_until() - now()) FROM (SELECT ${first} AS at) fx WHERE fx.at <= (SELECT crm_focus_until())))`;
}
