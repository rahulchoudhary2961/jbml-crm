import { AlignmentType, Document, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';
import { rupeeText } from '../email-templates/merge.js';
import { BLOCK_LINE, bankText, isInterState, type DocData, type DocImages } from './model.js';

const qty = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3))));

const para = (text: string, o: { bold?: boolean; size?: number; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; color?: string } = {}) =>
  new Paragraph({
    alignment: o.align,
    spacing: { after: 60 },
    children: text.split('\n').flatMap((t, i) => [new TextRun({ text: t, bold: o.bold, size: o.size ?? 20, color: o.color, break: i ? 1 : 0 })]),
  });

const pic = (data: Buffer, w: number, h: number) =>
  new Paragraph({ children: [new ImageRun({ type: data[0] === 0x89 ? 'png' : 'jpg', data, transformation: { width: w, height: h } })] });

function cell(text: string, width: number, o: { bold?: boolean; right?: boolean } = {}) {
  return new TableCell({
    width: { size: width, type: WidthType.PERCENTAGE },
    children: [para(text, { bold: o.bold, size: 18, align: o.right ? AlignmentType.RIGHT : AlignmentType.LEFT })],
  });
}

/** The same document as a Word file: the filled text with the blocks drawn as paragraphs and tables. */
export async function renderDocx(content: string, d: DocData, img: DocImages): Promise<Buffer> {
  const out: (Paragraph | Table)[] = [];
  for (const raw of content.split('\n')) {
    const line = raw.trimEnd();
    const block = BLOCK_LINE.exec(line.trim());
    if (block) out.push(...blockNodes(block[1], d, img));
    else if (line.startsWith('## ')) out.push(para(line.slice(3), { bold: true, size: 22 }));
    else if (line.startsWith('# ')) out.push(para(line.slice(2), { bold: true, size: 36 }));
    else out.push(para(line));
  }
  const doc = new Document({ title: d.title, creator: d.seller.name ?? 'CRM', sections: [{ children: out.length ? out : [para('')] }] });
  return Buffer.from(await Packer.toBuffer(doc));
}

function blockNodes(name: string, d: DocData, img: DocImages): (Paragraph | Table)[] {
  switch (name) {
    case 'header_block': {
      const n: (Paragraph | Table)[] = [];
      if (img.logo) n.push(pic(img.logo, 60, 60));
      n.push(para(d.seller.name ?? '', { bold: true, size: 28 }));
      const parts = [d.seller.address, d.seller.gstin ? `GSTIN: ${d.seller.gstin}` : '', d.seller.pan ? `PAN: ${d.seller.pan}` : '', [d.seller.phone, d.seller.email].filter(Boolean).join('  ·  ')].filter(Boolean) as string[];
      for (const p of parts) n.push(para(p, { size: 18, color: '6B7280' }));
      return n;
    }
    case 'items_table': {
      const w = [5, 38, 11, 10, 14, 7, 15];
      const head = ['#', 'Item', 'HSN/SAC', 'Qty', 'Rate', 'GST', 'Amount'];
      const rows = [
        new TableRow({ tableHeader: true, children: head.map((h, i) => cell(h, w[i], { bold: true, right: i >= 3 })) }),
        ...d.lines.map(
          (l, i) =>
            new TableRow({
              children: [String(i + 1), l.description, l.hsn ?? '', `${qty(l.quantity)}${l.unit ? ` ${l.unit}` : ''}`, rupeeText(l.rate), l.gstRate ? `${qty(l.gstRate)}%` : '', rupeeText(l.amount)].map((t, k) => cell(t, w[k], { right: k >= 3 })),
            })
        ),
      ];
      return [new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows })];
    }
    case 'gst_summary': {
      const t = d.totals;
      const rows: [string, string, boolean][] = [['Taxable value', rupeeText(t.subtotal), false]];
      if (isInterState(t)) rows.push(['IGST', rupeeText(t.igst), false]);
      else if (t.cgst || t.sgst) rows.push(['CGST', rupeeText(t.cgst), false], ['SGST', rupeeText(t.sgst), false]);
      rows.push(['Total', rupeeText(t.total), true]);
      return [new Table({ width: { size: 50, type: WidthType.PERCENTAGE }, alignment: AlignmentType.RIGHT, rows: rows.map(([a, b, bold]) => new TableRow({ children: [cell(a, 60, { bold }), cell(b, 40, { bold, right: true })] })) })];
    }
    case 'bank_block':
      return d.banks.length ? [para('Bank details', { bold: true }), ...d.banks.map((b) => para(`${d.banks.length > 1 && b.label ? `${b.label}\n` : ''}${bankText(b)}`))] : [];
    case 'qr_block':
      return img.qr ? [pic(img.qr, 100, 100), para('Scan to pay by UPI', { size: 18, color: '6B7280' })] : [];
    case 'signature_block': {
      const n: (Paragraph | Table)[] = [];
      if (img.stamp) n.push(pic(img.stamp, 110, 80));
      if (img.signature) n.push(pic(img.signature, 130, 60));
      if (n.length || d.signatory) n.push(para(`For ${d.seller.name ?? ''}${d.signatory ? `\n${d.signatory}` : ''}`, { size: 18, color: '6B7280' }));
      return n;
    }
    default:
      return [];
  }
}
