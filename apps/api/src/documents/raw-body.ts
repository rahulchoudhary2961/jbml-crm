import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import type { Request } from 'express';

/** The bytes of an upload sent as the request body (not JSON), refused as soon as they pass the limit. */
export function readBody(req: Request, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > max) return reject(new PayloadTooLargeException(`That file is over ${Math.round(max / 1024 / 1024)} MB`));
    // Sent as JSON, it was read already, and waiting for it would never end.
    if (req.readableEnded) return reject(new BadRequestException('Send the file itself, not JSON'));
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) {
        reject(new PayloadTooLargeException(`That file is over ${Math.round(max / 1024 / 1024)} MB`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => (size === 0 ? reject(new BadRequestException('Choose a file first')) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

/** PNG or JPEG, by the file's first bytes, not by what its name or header claims. */
export function imageType(b: Buffer): 'image/png' | 'image/jpeg' | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return null;
}
