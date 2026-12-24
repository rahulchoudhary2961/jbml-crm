import { promisify } from 'node:util';
import { crc32, deflateRaw } from 'node:zlib';

const deflate = promisify(deflateRaw);
/** 1 January 1980, the first day a zip file can name: the parts carry no date of their own. */
const NO_DATE = 0x0021;

/**
 * A zip file from named parts, which is what an Excel workbook is. Node compresses them itself, off the main thread: a big sheet takes a
 * tenth of the time it takes in JavaScript, and other requests are answered meanwhile. Names are plain ASCII.
 */
export async function zipOf(parts: [name: string, data: Buffer][]): Promise<Buffer> {
  const body: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of parts) {
    const packed = await deflate(data, { level: 5 });
    const file = Buffer.from(name, 'ascii');
    // The same 26 bytes stand before each part and in the list at the end.
    const about = Buffer.alloc(26);
    about.writeUInt16LE(20, 0); // needs zip 2.0
    about.writeUInt16LE(8, 4); // deflate
    about.writeUInt16LE(NO_DATE, 8);
    about.writeUInt32LE(crc32(data), 10);
    about.writeUInt32LE(packed.length, 14);
    about.writeUInt32LE(data.length, 18);
    about.writeUInt16LE(file.length, 22);
    body.push(Buffer.from('PK\x03\x04', 'latin1'), about, file, packed);
    // In the list: "made by" zip 2.0, the details above, no comment, no special marks, and where the part starts.
    const where = Buffer.alloc(14);
    where.writeUInt32LE(offset, 10);
    directory.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), about, where, file);
    offset += 30 + file.length + packed.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(parts.length, 4);
  end.writeUInt16LE(parts.length, 6);
  end.writeUInt32LE(list.length, 8);
  end.writeUInt32LE(offset, 12);
  return Buffer.concat([...body, list, Buffer.from('PK\x05\x06', 'latin1'), end]);
}
