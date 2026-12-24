import { StreamableFile } from '@nestjs/common';
import type { Response } from 'express';

/**
 * How a browser is told to treat a file and what to call it: a plain name every browser understands and, when that is not the whole name
 * (Hindi, accents, spaces), the real one beside it.
 */
export function disposition(filename: string, inline = false): string {
  // Half of a character, left where a long name was cut, cannot be written in an address.
  const name = filename.replace(/\p{Cs}/gu, '');
  const plain = name.replace(/[^\w.-]+/g, '_').replace(/_{2,}/g, '_');
  const real = plain === name ? '' : `; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
  return `${inline ? 'inline' : 'attachment'}; filename="${plain}"${real}`;
}

/** Sends a file as it is: its own type, never guessed by the browser and never kept by a cache on the way. An attachment, unless `inline`. */
export function sendFile(res: Response, f: { data: Buffer; contentType: string; filename?: string }, inline = false) {
  res.setHeader('Content-Type', f.contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  if (f.filename) res.setHeader('Content-Disposition', disposition(f.filename, inline));
  return new StreamableFile(f.data);
}
