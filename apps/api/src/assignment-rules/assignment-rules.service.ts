import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { NotificationsService } from '../collab/notifications.service.js';
import { buildUpdate } from '../common/db-helpers.js';

@Injectable()
export class AssignmentRulesService {
  constructor(
    private db: DatabaseService,
    private notifications: NotificationsService
  ) {}

  async createRule(
    tenantId: string,
    data: {
      name: string;
      rule_type: 'source' | 'round_robin' | 'fixed_user';
      source_match?: string;
      assigned_to_user_id?: string;
      round_robin_pool?: string;
      priority?: number;
    }
  ) {
    if (!data?.name?.trim()) throw new BadRequestException('Give the rule a name');
    if (!['source', 'round_robin', 'fixed_user'].includes(data.rule_type)) {
      throw new BadRequestException('rule_type must be source, round_robin or fixed_user');
    }
    if (data.rule_type === 'source' && !data.source_match?.trim()) {
      throw new BadRequestException('Say which lead source this rule matches');
    }
    const pool = Array.isArray(data.round_robin_pool)
      ? (data.round_robin_pool as string[])
      : String(data.round_robin_pool ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    const people = data.rule_type === 'round_robin' ? pool : [data.assigned_to_user_id ?? ''];
    if (people.length === 0 || people.some((p) => !p)) {
      throw new BadRequestException(data.rule_type === 'round_robin' ? 'Pick the people to rotate between' : 'Pick who gets the leads');
    }
    const active = await this.db.query(
      `SELECT id FROM tenant_members() WHERE status = 'active' AND id = ANY($1::uuid[])`,
      [people],
      { tenantId }
    );
    if (active.rows.length !== new Set(people).size) {
      throw new BadRequestException('Everyone in a rule must be an active member of this company');
    }
    data = {
      ...data,
      name: data.name.trim(),
      round_robin_pool: data.rule_type === 'round_robin' ? pool.join(',') : undefined,
      assigned_to_user_id: data.rule_type === 'round_robin' ? undefined : data.assigned_to_user_id,
    };
    const result = await this.db.query(
      `INSERT INTO assignment_rules (tenant_id, name, rule_type, source_match,
                                     assigned_to_user_id, round_robin_pool, priority)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, name, rule_type, source_match, assigned_to_user_id,
                 round_robin_pool, priority, is_active`,
      [
        tenantId,
        data.name,
        data.rule_type,
        data.source_match || null,
        data.assigned_to_user_id || null,
        data.round_robin_pool || null,
        data.priority || 0,
      ],
      { tenantId }
    );

    return result.rows[0];
  }

  async getRules(tenantId: string, { skip = 0, take = 50 } = {}) {
    const result = await this.db.query(
      `SELECT id, name, rule_type, source_match, assigned_to_user_id,
              round_robin_pool, priority, is_active, created_at
       FROM assignment_rules WHERE tenant_id = $1 AND is_active = true
       ORDER BY priority DESC, created_at DESC LIMIT $2 OFFSET $3`,
      [tenantId, take, skip],
      { tenantId }
    );

    return result.rows;
  }

  async getRule(tenantId: string, ruleId: string) {
    const result = await this.db.query(
      `SELECT id, name, rule_type, source_match, assigned_to_user_id,
              round_robin_pool, priority, is_active, created_at
       FROM assignment_rules WHERE id = $1`,
      [ruleId],
      { tenantId }
    );

    return result.rows[0] || null;
  }

  async updateRule(
    tenantId: string,
    ruleId: string,
    data: Partial<{
      name: string;
      source_match: string;
      assigned_to_user_id: string;
      round_robin_pool: string;
      priority: number;
      is_active: boolean;
    }>
  ) {
    const update = buildUpdate(data, [
      'name', 'source_match', 'assigned_to_user_id', 'round_robin_pool', 'priority', 'is_active',
    ]);
    const fields = update.fields;
    const values: unknown[] = [ruleId, ...update.values];

    if (fields.length === 0) {
      return this.getRule(tenantId, ruleId);
    }

    const result = await this.db.query(
      `UPDATE assignment_rules SET ${fields.join(', ')}, updated_at = now() WHERE id = $1
       RETURNING id, name, rule_type, source_match, assigned_to_user_id,
                 round_robin_pool, priority, is_active`,
      values,
      { tenantId }
    );

    return result.rows[0] || null;
  }

  async deleteRule(tenantId: string, ruleId: string) {
    const result = await this.db.query(
      `UPDATE assignment_rules SET is_active = false WHERE id = $1 RETURNING id`,
      [ruleId],
      { tenantId }
    );

    return result.rows.length > 0;
  }

  /**
   * Gives a lead an owner from the first matching active rule (CRM-04) and
   * records the rule's name on the lead. Deactivated people are skipped.
   */
  async assignLead(tenantId: string, leadId: string, source?: string) {
    return this.db.transaction(async (client) => {
      const active = new Set(
        (await client.query(`SELECT id FROM tenant_members() WHERE status = 'active'`)).rows.map((r) => r.id as string)
      );
      const rules = await client.query(
        `SELECT id, name, rule_type, source_match, assigned_to_user_id, round_robin_pool, round_robin_index
         FROM assignment_rules WHERE is_active = true
         ORDER BY priority DESC, created_at
         FOR UPDATE`
      );

      let assignedUserId: string | null = null;
      let ruleName: string | null = null;
      for (const rule of rules.rows) {
        if (rule.rule_type === 'source') {
          if (!source || String(rule.source_match ?? '').toLowerCase() !== source.toLowerCase()) continue;
          if (!active.has(rule.assigned_to_user_id)) continue;
          assignedUserId = rule.assigned_to_user_id;
        } else if (rule.rule_type === 'fixed_user') {
          if (!active.has(rule.assigned_to_user_id)) continue;
          assignedUserId = rule.assigned_to_user_id;
        } else if (rule.rule_type === 'round_robin' && rule.round_robin_pool) {
          const pool = String(rule.round_robin_pool)
            .split(',')
            .map((id: string) => id.trim())
            .filter((id: string) => active.has(id));
          if (pool.length === 0) continue;
          const index = (rule.round_robin_index || 0) % pool.length;
          assignedUserId = pool[index];
          await client.query(`UPDATE assignment_rules SET round_robin_index = $1 WHERE id = $2`, [index + 1, rule.id]);
        } else {
          continue;
        }
        ruleName = rule.name;
        break;
      }

      if (assignedUserId) {
        await client.query(
          `UPDATE leads SET owner_id = $1, assigned_at = now(), assigned_rule = $3, updated_at = now()
           WHERE id = $2 AND owner_id IS NULL`,
          [assignedUserId, leadId, ruleName]
        );
        const lead = (await client.query(`SELECT name FROM leads WHERE id = $1`, [leadId])).rows[0];
        // The lead's timeline shows which rule gave it its owner (CRM-04, CRM-20).
        await client.query(
          `INSERT INTO lead_activities (tenant_id, lead_id, activity_type, new_value, body) VALUES ($1, $2, 'owner_change', $3, $4)`,
          [tenantId, leadId, assignedUserId, `By the rule “${ruleName}”`]
        );
        await this.notifications.notify({ tenantId }, [assignedUserId], {
          type: 'lead_assigned',
          title: `New lead for you: ${lead?.name ?? 'a lead'} (rule “${ruleName}”)`,
          link: `/leads?open=${leadId}`,
        }, client);
      }
      return { lead_id: leadId, assigned_to_user_id: assignedUserId, rule: ruleName };
    }, { tenantId, system: true });
  }

  /**
   * The same rules, for a deal that arrived without an owner (CRM-38: with leads turned off, a web enquiry is a deal). The deal's
   * timeline shows which rule gave it its owner.
   */
  async assignDeal(tenantId: string, dealId: string, source?: string) {
    return this.db.transaction(async (client) => {
      const active = new Set((await client.query(`SELECT id FROM tenant_members() WHERE status = 'active'`)).rows.map((r) => r.id as string));
      const rules = await client.query(
        `SELECT id, name, rule_type, source_match, assigned_to_user_id, round_robin_pool, round_robin_index
         FROM assignment_rules WHERE is_active = true ORDER BY priority DESC, created_at FOR UPDATE`
      );
      let assignedUserId: string | null = null;
      let ruleName: string | null = null;
      for (const rule of rules.rows) {
        if (rule.rule_type === 'source') {
          if (!source || String(rule.source_match ?? '').toLowerCase() !== source.toLowerCase()) continue;
          if (!active.has(rule.assigned_to_user_id)) continue;
          assignedUserId = rule.assigned_to_user_id;
        } else if (rule.rule_type === 'fixed_user') {
          if (!active.has(rule.assigned_to_user_id)) continue;
          assignedUserId = rule.assigned_to_user_id;
        } else if (rule.rule_type === 'round_robin' && rule.round_robin_pool) {
          const pool = String(rule.round_robin_pool).split(',').map((id: string) => id.trim()).filter((id: string) => active.has(id));
          if (pool.length === 0) continue;
          const index = (rule.round_robin_index || 0) % pool.length;
          assignedUserId = pool[index];
          await client.query(`UPDATE assignment_rules SET round_robin_index = $1 WHERE id = $2`, [index + 1, rule.id]);
        } else {
          continue;
        }
        ruleName = rule.name;
        break;
      }
      if (assignedUserId) {
        const done = await client.query(`UPDATE deals SET owner_id = $1, updated_at = now() WHERE id = $2 AND owner_id IS NULL RETURNING name`, [assignedUserId, dealId]);
        if (done.rows[0]) {
          await client.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value, body) VALUES ($1, $2, 'owner_change', $3, $4)`, [tenantId, dealId, assignedUserId, `By the rule “${ruleName}”`]);
          // The enquiry that came in with the deal waited with the company's fallback person; it is the new owner's now.
          await client.query(`UPDATE crm_activities SET responsible_id = $1, updated_at = now() WHERE deal_id = $2 AND kind = 'incoming' AND completed_at IS NULL`, [assignedUserId, dealId]);
          await this.notifications.notify({ tenantId }, [assignedUserId], { type: 'deal_assigned', title: `New deal for you: ${done.rows[0].name} (rule “${ruleName}”)`, link: `/deals/${dealId}` }, client);
        }
      }
      return { deal_id: dealId, assigned_to_user_id: assignedUserId, rule: ruleName };
    }, { tenantId, system: true });
  }

  /** Runs the rules for every lead that has no owner yet (after an import). */
  async assignUnowned(tenantId: string) {
    const hasRules = await this.db.query(`SELECT 1 FROM assignment_rules WHERE is_active LIMIT 1`, [], { tenantId, system: true });
    if (hasRules.rows.length === 0) return { assigned: 0 };
    const leads = await this.db.query(
      `SELECT id, source FROM leads WHERE owner_id IS NULL ORDER BY created_at LIMIT 5000`,
      [],
      { tenantId, system: true }
    );
    let assigned = 0;
    for (const l of leads.rows) {
      const r = await this.assignLead(tenantId, l.id, l.source ?? undefined);
      if (r.assigned_to_user_id) assigned++;
    }
    return { assigned };
  }
}
