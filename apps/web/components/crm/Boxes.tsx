'use client';

import { Fragment, type ReactNode } from 'react';
import { orderBoxes, useFormLayout, type RecordKind } from '@/lib/form-layouts';

/**
 * The boxes of a record page, in the company's or the person's order, without the hidden ones (ADM-13). A page with two columns uses one
 * for each, with the same kind of record: each orders its own boxes.
 */
export function Boxes({ entity, pipelineId, boxes }: { entity: RecordKind; pipelineId?: string | null; boxes: Record<string, ReactNode> }) {
  const answer = useFormLayout(`boxes:${entity}`, pipelineId);
  return orderBoxes(answer?.layout, Object.keys(boxes)).map((k) => <Fragment key={k}>{boxes[k]}</Fragment>);
}
