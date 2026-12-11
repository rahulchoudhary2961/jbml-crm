import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { buildUpdate } from '../common/db-helpers.js';

@Injectable()
export class AssignmentRulesService {
  constructor(private db: DatabaseService) {}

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

  async assignLead(tenantId: string, leadId: string, source?: string) {
    const rules = await this.db.query(
      `SELECT id, rule_type, source_match, assigned_to_user_id,
              round_robin_pool, round_robin_index
       FROM assignment_rules
       WHERE tenant_id = $1 AND is_active = true
       ORDER BY priority DESC`,
      [tenantId],
      { tenantId }
    );

    let assignedUserId: string | null = null;

    for (const rule of rules.rows) {
      if (rule.rule_type === 'source' && rule.source_match === source) {
        assignedUserId = rule.assigned_to_user_id;
        break;
      } else if (rule.rule_type === 'fixed_user') {
        assignedUserId = rule.assigned_to_user_id;
        break;
      } else if (rule.rule_type === 'round_robin' && rule.round_robin_pool) {
        const pool = rule.round_robin_pool.split(',').map((id: string) => id.trim());
        const nextIndex = (rule.round_robin_index || 0) % pool.length;
        assignedUserId = pool[nextIndex];

        await this.db.query(
          `UPDATE assignment_rules SET round_robin_index = $1 WHERE id = $2`,
          [nextIndex + 1, rule.id],
          { tenantId }
        );
        break;
      }
    }

    if (assignedUserId) {
      await this.db.query(
        `UPDATE leads SET owner_id = $1, updated_at = now() WHERE id = $2`,
        [assignedUserId, leadId],
        { tenantId }
      );
    }

    return { lead_id: leadId, assigned_to_user_id: assignedUserId };
  }
}
