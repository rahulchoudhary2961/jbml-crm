/**
 * The address of a shared document's page (CRM-40), in full, because it goes into messages to customers. The web app builds the same one
 * from its own address (lib/documents.ts). WEB_URL is where people open the app; without it, the address requests are accepted from.
 */
export const publicDocumentLink = (token: string): string => `${webAddress()}/d/${token}`;

/** Where people open the app, for links in emails and messages. */
export const webAddress = (): string => (process.env.WEB_URL || process.env.CORS_ORIGIN || 'http://localhost:3000').replace(/\/+$/, '');
