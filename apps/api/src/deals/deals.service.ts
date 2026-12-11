import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

@Injectable()
export class DealsService {
  constructor(private db: DatabaseService) {}

  async getPipelines(tenantId: string) {
    const result = await this.db.query(
      `SELECT id, name, is_default FROM pipelines
       WHERE tenant_id = $1 ORDER BY is_default DESC, name`,
      [tenantId],
      { tenantId }
    );
    return result.rows;
  }

  async getPipelineWithStages(tenantId: string, pipelineId: string) {
    const result = await this.db.query(
      `SELECT p.id, p.name, p.is_default,
              json_agg(json_build_object(
                'id', s.id,
                'name', s.name,
                'position', s.position
              ) ORDER BY s.position) as stages
       FROM pipelines p
       LEFT JOIN pipeline_stages s ON p.id = s.pipeline_id
       WHERE p.tenant_id = $1 AND p.id = $2
       GROUP BY p.id, p.name, p.is_default`,
      [tenantId, pipelineId],
      { tenantId }
    );
    return result.rows[0] || null;
  }

  async getDealsByPipeline(tenantId: string, pipelineId: string) {
    const result = await this.db.query(
      `SELECT id, name, stage_id, value, win_probability, expected_close_date,
              owner_id, status, created_at
       FROM deals
       WHERE tenant_id = $1 AND pipeline_id = $2 AND status = 'open'
       ORDER BY stage_id, created_at DESC`,
      [tenantId, pipelineId],
      { tenantId }
    );
    return result.rows;
  }

  async createDeal(
    tenantId: string,
    data: {
      name: string;
      pipeline_id: string;
      stage_id?: string;
      value?: number;
      win_probability?: number;
      owner_id?: string;
      expected_close_date?: string;
    }
  ) {
    // A deal with no stage would not show on the board, so start it in the first stage.
    let stageId = data.stage_id || null;
    if (!stageId) {
      const stage = await this.db.query(
        `SELECT id FROM pipeline_stages WHERE pipeline_id = $1 ORDER BY position LIMIT 1`,
        [data.pipeline_id],
        { tenantId }
      );
      stageId = stage.rows[0]?.id ?? null;
    }

    const result = await this.db.query(
      `INSERT INTO deals (
        tenant_id, name, pipeline_id, stage_id, value,
        win_probability, owner_id, expected_close_date, status
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'open')
       RETURNING id, name, stage_id, value, win_probability,
                 owner_id, status, created_at`,
      [
        tenantId,
        data.name,
        data.pipeline_id,
        stageId,
        data.value ?? null,
        data.win_probability ?? 0,
        data.owner_id || null,
        data.expected_close_date || null,
      ],
      { tenantId }
    );

    return result.rows[0];
  }

  async updateDeal(
    tenantId: string,
    dealId: string,
    data: Partial<{
      name: string;
      stage_id: string;
      value: number;
      win_probability: number;
      owner_id: string;
      status: string;
      expected_close_date: string;
    }>
  ) {
    const fields: any[] = [];
    const values: unknown[] = [dealId];
    let paramCount = 2;

    if (data.name !== undefined) {
      fields.push(`name = $${paramCount++}`);
      values.push(data.name);
    }
    if (data.stage_id !== undefined) {
      fields.push(`stage_id = $${paramCount++}`);
      values.push(data.stage_id);
    }
    if (data.value !== undefined) {
      fields.push(`value = $${paramCount++}`);
      values.push(data.value);
    }
    if (data.win_probability !== undefined) {
      fields.push(`win_probability = $${paramCount++}`);
      values.push(data.win_probability);
    }
    if (data.owner_id !== undefined) {
      fields.push(`owner_id = $${paramCount++}`);
      values.push(data.owner_id);
    }
    if (data.status !== undefined) {
      fields.push(`status = $${paramCount++}`);
      values.push(data.status);
      fields.push(`status_updated_at = now()`);
    }
    if (data.expected_close_date !== undefined) {
      fields.push(`expected_close_date = $${paramCount++}`);
      values.push(data.expected_close_date);
    }

    if (fields.length === 0) {
      return this.getDeal(tenantId, dealId);
    }

    const result = await this.db.query(
      `UPDATE deals
       SET ${fields.join(', ')}, updated_at = now()
       WHERE id = $1
       RETURNING id, name, stage_id, value, win_probability,
                 owner_id, status, created_at, updated_at`,
      values,
      { tenantId }
    );

    return result.rows[0] || null;
  }

  async getDeal(tenantId: string, dealId: string) {
    const result = await this.db.query(
      `SELECT id, name, stage_id, value, win_probability,
              owner_id, status, expected_close_date, created_at, updated_at
       FROM deals WHERE id = $1`,
      [dealId],
      { tenantId }
    );
    return result.rows[0] || null;
  }

  async deleteDeal(tenantId: string, dealId: string) {
    const result = await this.db.query(
      `DELETE FROM deals WHERE id = $1 RETURNING id`,
      [dealId],
      { tenantId }
    );
    return result.rows.length > 0;
  }
}
