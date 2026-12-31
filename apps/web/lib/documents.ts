// Documents from templates (CRM-40): types and file helpers for the browser.
import { ApiError } from './api';

export type DocRecordType = 'deal' | 'quote' | 'invoice';

export interface DocTemplateSummary {
  key: string;
  name: string;
  record_type: DocRecordType;
  format: 'text' | 'docx';
  builtin: boolean;
}
export interface DocField {
  key: string;
  label: string;
  group: string;
}
export interface DocPreview {
  template: { key: string; name: string; format: 'text' | 'docx' };
  name: string;
  content: string;
  html: string;
  fields?: { key: string; value: string }[];
  can_save: boolean;
  /** The client's sets of legal details, when there is more than one, and the one this document has (CRM-08). */
  bill_sets: { id: string | null; name: string; gstin: string | null }[];
  detail_set_id: string | null;
}
export interface SavedDocument {
  id: string;
  name: string;
  template_name: string;
  created_at: string;
  user_name: string | null;
  link_token: string | null;
}

export const RECORD_LABEL: Record<DocRecordType, string> = { deal: 'deal', quote: 'quote', invoice: 'invoice' };

/** Fetches a file from the API with the session headers (a plain link cannot carry them). */
export async function apiFile(path: string, init: { method?: string; body?: Blob | ArrayBuffer } = {}): Promise<Blob> {
  const token = localStorage.getItem('token');
  const tenantId = localStorage.getItem('tenantId');
  if (!token || !tenantId) {
    window.location.replace('/signin');
    throw new ApiError('Please sign in', 401);
  }
  const res = await fetch(`/api${path}`, {
    method: init.method ?? 'GET',
    headers: { Authorization: `Bearer ${token}`, 'X-Tenant-ID': tenantId, ...(init.body ? { 'Content-Type': 'application/octet-stream' } : {}) },
    body: init.body,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError((Array.isArray(data.message) ? data.message.join(', ') : data.message) || 'Something went wrong. Please try again.', res.status);
  }
  return res.blob();
}

/** Uploads a file as the request body and returns the JSON reply. */
export async function apiUpload<T>(path: string, file: File, method = 'PUT'): Promise<T> {
  const blob = await apiFile(path, { method, body: file });
  return JSON.parse(await blob.text()) as T;
}

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Opens the PDF in the browser's print dialog, from a hidden frame. */
export function printBlob(blob: Blob) {
  const url = URL.createObjectURL(blob);
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  frame.src = url;
  frame.onload = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch {
      window.open(url, '_blank');
    }
    setTimeout(() => {
      frame.remove();
      URL.revokeObjectURL(url);
    }, 60_000);
  };
  document.body.appendChild(frame);
}

/**
 * The page of a shared document (app/d), for anyone who has the link. The API builds the same address for messages (documents/public-link.ts).
 * Links made before there was a page, /api/public/documents/…, still open the PDF itself.
 */
export const publicLink = (token: string) => `${window.location.origin}/d/${token}`;

/** A document's name as a file name: letters of every script, digits, dots and dashes; anything else becomes "_". */
export const fileBase = (name: string) => name.replace(/[^\p{L}\p{M}\p{N}_.-]+/gu, '_');
