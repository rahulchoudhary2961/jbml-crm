/**
 * The address of a shared document's page (CRM-40), in full, because it goes into messages to customers. The web app builds the same one
 * from its own address (lib/documents.ts). WEB_URL is where people open the app; without it, the address requests are accepted from.
 */
export function publicDocumentLink(token: string): string {
  const web = process.env.WEB_URL || process.env.CORS_ORIGIN || 'http://localhost:3000';
  return `${web.replace(/\/+$/, '')}/d/${token}`;
}
