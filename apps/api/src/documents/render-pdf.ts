import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import PDFDocument from 'pdfkit';
import { rupeeText } from '../email-templates/merge.js';
import { BLOCK_LINE, bankText, isInterState, type DocData, type DocImages } from './model.js';

const require = createRequire(import.meta.url);
// DejaVu Sans has the rupee sign, which the standard PDF fonts do not.
const FONT_DIR = join(dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');
const REGULAR = join(FONT_DIR, 'DejaVuSans.ttf');
const BOLD = join(FONT_DIR, 'DejaVuSans-Bold.ttf');

const M = 40;
const W = 595.28 - 2 * M;
const INK = '#1f2937';
const MUTED = '#6b7280';
const LINE = '#d1d5db';

const qty = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3))));

/** Draws the document as an A4 PDF: the filled text, with the blocks (header, table of lines, GST split, bank, QR, stamp) in place. */
export function renderPdf(content: string, data: DocData, images: DocImages): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: M, info: { Title: data.title, Producer: 'CRM' }, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      draw(doc, content, data, images);
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function room(doc: PDFKit.PDFDocument, h: number) {
  if (doc.y + h > doc.page.height - M) doc.addPage();
}

function image(doc: PDFKit.PDFDocument, buf: Buffer, x: number, y: number, fit: [number, number]) {
  try {
    doc.image(buf, x, y, { fit });
  } catch {
    // An image the PDF library cannot read is left out rather than failing the document.
  }
}

function draw(doc: PDFKit.PDFDocument, content: string, d: DocData, img: DocImages) {
  doc.font(REGULAR).fontSize(10).fillColor(INK);
  for (const raw of content.split('\n')) {
    const line = raw.trimEnd();
    const block = BLOCK_LINE.exec(line.trim());
    if (block) {
      drawBlock(doc, block[1], d, img);
    } else if (line.startsWith('## ')) {
      room(doc, 24);
      doc.moveDown(0.3).font(BOLD).fontSize(11).text(line.slice(3), M, doc.y, { width: W }).font(REGULAR).fontSize(10);
    } else if (line.startsWith('# ')) {
      room(doc, 34);
      doc.moveDown(0.3).font(BOLD).fontSize(18).text(line.slice(2), M, doc.y, { width: W }).font(REGULAR).fontSize(10).moveDown(0.3);
    } else if (line === '') {
      doc.moveDown(0.6);
    } else {
      doc.text(line, M, doc.y, { width: W });
    }
  }
}

function drawBlock(doc: PDFKit.PDFDocument, name: string, d: DocData, img: DocImages) {
  switch (name) {
    case 'header_block': {
      const top = doc.y;
      let x = M;
      if (img.logo) {
        image(doc, img.logo, M, top, [60, 60]);
        x = M + 72;
      }
      doc.font(BOLD).fontSize(14).text(d.seller.name ?? '', x, top, { width: W - (x - M) });
      doc.font(REGULAR).fontSize(9).fillColor(MUTED);
      const parts = [d.seller.address, d.seller.gstin ? `GSTIN: ${d.seller.gstin}` : '', d.seller.pan ? `PAN: ${d.seller.pan}` : '', [d.seller.phone, d.seller.email].filter(Boolean).join('  ·  ')].filter(Boolean) as string[];
      for (const p of parts) doc.text(p, x, doc.y, { width: W - (x - M) });
      doc.fillColor(INK).fontSize(10);
      doc.y = Math.max(doc.y, top + (img.logo ? 64 : 0)) + 6;
      doc.moveTo(M, doc.y).lineTo(M + W, doc.y).strokeColor(LINE).stroke();
      doc.moveDown(0.8);
      break;
    }
    case 'items_table':
      itemsTable(doc, d);
      break;
    case 'gst_summary':
      gstSummary(doc, d);
      break;
    case 'bank_block': {
      if (!d.banks.length) break;
      room(doc, 30 + d.banks.length * 60);
      doc.font(BOLD).text('Bank details', M, doc.y).font(REGULAR);
      for (const b of d.banks) {
        const t = bankText(b);
        room(doc, 14 * (t.split('\n').length + 1));
        if (b.label && d.banks.length > 1) doc.fillColor(MUTED).text(b.label).fillColor(INK);
        doc.text(t, M, doc.y, { width: W });
        doc.moveDown(0.4);
      }
      break;
    }
    case 'qr_block': {
      if (!img.qr) break;
      room(doc, 120);
      const y = doc.y;
      image(doc, img.qr, M, y, [100, 100]);
      doc.fontSize(9).fillColor(MUTED).text('Scan to pay by UPI', M + 110, y + 40, { width: 200 }).fillColor(INK).fontSize(10);
      doc.y = y + 108;
      break;
    }
    case 'signature_block': {
      if (!img.stamp && !img.signature && !d.signatory) break;
      room(doc, 120);
      const y = doc.y + 6;
      if (img.stamp) image(doc, img.stamp, M + W - 260, y, [110, 80]);
      if (img.signature) image(doc, img.signature, M + W - 130, y, [130, 60]);
      doc.fontSize(9).fillColor(MUTED).text(`For ${d.seller.name ?? ''}${d.signatory ? `\n${d.signatory}` : ''}`, M + W - 260, y + 86, { width: 260, align: 'right' }).fillColor(INK).fontSize(10);
      break;
    }
    default:
      break;
  }
}

const COLS = [
  { key: 'n', label: '#', w: 22, align: 'left' as const },
  { key: 'd', label: 'Item', w: 206, align: 'left' as const },
  { key: 'h', label: 'HSN/SAC', w: 56, align: 'left' as const },
  { key: 'q', label: 'Qty', w: 44, align: 'right' as const },
  { key: 'r', label: 'Rate', w: 72, align: 'right' as const },
  { key: 'g', label: 'GST', w: 36, align: 'right' as const },
  { key: 'a', label: 'Amount', w: 79, align: 'right' as const },
];

function rowCells(doc: PDFKit.PDFDocument, cells: Record<string, string>, y: number, bold: boolean, fill?: string) {
  doc.font(bold ? BOLD : REGULAR).fontSize(9);
  const h = Math.max(...COLS.map((c) => doc.heightOfString(cells[c.key] ?? '', { width: c.w - 6 }))) + 8;
  if (fill) doc.rect(M, y, W, h).fill(fill).fillColor(INK);
  let x = M;
  for (const c of COLS) {
    doc.text(cells[c.key] ?? '', x + 3, y + 4, { width: c.w - 6, align: c.align });
    x += c.w;
  }
  doc.moveTo(M, y + h).lineTo(M + W, y + h).strokeColor(LINE).stroke();
  doc.font(REGULAR).fontSize(10);
  return h;
}

function itemsTable(doc: PDFKit.PDFDocument, d: DocData) {
  const head = { n: '#', d: 'Item', h: 'HSN/SAC', q: 'Qty', r: 'Rate', g: 'GST', a: 'Amount' };
  room(doc, 40);
  let y = doc.y + 2;
  y += rowCells(doc, head, y, true, '#f3f4f6');
  d.lines.forEach((l, i) => {
    const cells = { n: String(i + 1), d: l.description, h: l.hsn ?? '', q: `${qty(l.quantity)}${l.unit ? ` ${l.unit}` : ''}`, r: rupeeText(l.rate), g: l.gstRate ? `${qty(l.gstRate)}%` : '', a: rupeeText(l.amount) };
    doc.font(REGULAR).fontSize(9);
    const need = Math.max(...COLS.map((c) => doc.heightOfString(cells[c.key as keyof typeof cells] ?? '', { width: c.w - 6 }))) + 8;
    if (y + need > doc.page.height - M) {
      doc.addPage();
      y = M;
      y += rowCells(doc, head, y, true, '#f3f4f6');
    }
    y += rowCells(doc, cells, y, false);
  });
  doc.y = y + 8;
  doc.x = M;
}

function gstSummary(doc: PDFKit.PDFDocument, d: DocData) {
  const t = d.totals;
  const rows: [string, string, boolean][] = [['Taxable value', rupeeText(t.subtotal), false]];
  if (isInterState(t)) rows.push(['IGST', rupeeText(t.igst), false]);
  else if (t.cgst || t.sgst) rows.push(['CGST', rupeeText(t.cgst), false], ['SGST', rupeeText(t.sgst), false]);
  rows.push(['Total', rupeeText(t.total), true]);
  room(doc, rows.length * 18 + 10);
  let y = doc.y;
  for (const [label, value, bold] of rows) {
    doc.font(bold ? BOLD : REGULAR).fontSize(bold ? 11 : 10);
    doc.text(label, M + W - 230, y, { width: 110 });
    doc.text(value, M + W - 120, y, { width: 120, align: 'right' });
    y += bold ? 20 : 16;
  }
  doc.font(REGULAR).fontSize(10);
  doc.y = y + 4;
  doc.x = M;
}
