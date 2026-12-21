import { rupeeText, toHtml } from '../email-templates/merge.js';
import { BLOCK_LINE, bankText, isInterState, type DocData, type DocImages } from './model.js';

const esc = (s: string) => toHtml(s);
const qty = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3))));
const mime = (b: Buffer) => (b[0] === 0x89 ? 'image/png' : 'image/jpeg');
const dataUri = (b: Buffer) => `data:${mime(b)};base64,${b.toString('base64')}`;

/**
 * The preview of a document: every character of text and every value is escaped, so nothing a person types can run in the page.
 * Only the images (logo, QR code, stamp, signature) are embedded, as data addresses made here from bytes.
 */
export function renderHtml(content: string, d: DocData, img: DocImages): string {
  const out: string[] = [];
  for (const raw of content.split('\n')) {
    const line = raw.trimEnd();
    const block = BLOCK_LINE.exec(line.trim());
    if (block) out.push(blockHtml(block[1], d, img));
    else if (line.startsWith('## ')) out.push(`<h3>${esc(line.slice(3))}</h3>`);
    else if (line.startsWith('# ')) out.push(`<h2>${esc(line.slice(2))}</h2>`);
    else if (line === '') out.push('<div class="gap"></div>');
    else out.push(`<p>${esc(line)}</p>`);
  }
  return out.join('\n');
}

function blockHtml(name: string, d: DocData, img: DocImages): string {
  switch (name) {
    case 'header_block': {
      const parts = [d.seller.address, d.seller.gstin ? `GSTIN: ${d.seller.gstin}` : '', d.seller.pan ? `PAN: ${d.seller.pan}` : '', [d.seller.phone, d.seller.email].filter(Boolean).join(' · ')].filter(Boolean) as string[];
      return `<div class="head">${img.logo ? `<img class="logo" alt="Logo" src="${dataUri(img.logo)}">` : ''}<div><strong>${esc(d.seller.name ?? '')}</strong>${parts.map((p) => `<div class="muted">${esc(p)}</div>`).join('')}</div></div>`;
    }
    case 'items_table': {
      const rows = d.lines
        .map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.description)}</td><td>${esc(l.hsn ?? '')}</td><td class="r">${esc(`${qty(l.quantity)}${l.unit ? ` ${l.unit}` : ''}`)}</td><td class="r">${esc(rupeeText(l.rate))}</td><td class="r">${l.gstRate ? `${esc(qty(l.gstRate))}%` : ''}</td><td class="r">${esc(rupeeText(l.amount))}</td></tr>`)
        .join('');
      return `<table class="items"><thead><tr><th>#</th><th>Item</th><th>HSN/SAC</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">GST</th><th class="r">Amount</th></tr></thead><tbody>${rows}</tbody></table>`;
    }
    case 'gst_summary': {
      const t = d.totals;
      const rows: [string, string, boolean][] = [['Taxable value', rupeeText(t.subtotal), false]];
      if (isInterState(t)) rows.push(['IGST', rupeeText(t.igst), false]);
      else if (t.cgst || t.sgst) rows.push(['CGST', rupeeText(t.cgst), false], ['SGST', rupeeText(t.sgst), false]);
      rows.push(['Total', rupeeText(t.total), true]);
      return `<table class="sum">${rows.map(([a, b, bold]) => `<tr${bold ? ' class="b"' : ''}><td>${esc(a)}</td><td class="r">${esc(b)}</td></tr>`).join('')}</table>`;
    }
    case 'bank_block':
      return d.banks.length ? `<div class="bank"><strong>Bank details</strong>${d.banks.map((b) => `<p>${d.banks.length > 1 && b.label ? `<span class="muted">${esc(b.label)}</span><br>` : ''}${esc(bankText(b))}</p>`).join('')}</div>` : '';
    case 'qr_block':
      return img.qr ? `<div class="qr"><img alt="UPI QR code" src="${dataUri(img.qr)}"><span class="muted">Scan to pay by UPI</span></div>` : '';
    case 'signature_block':
      return img.stamp || img.signature || d.signatory
        ? `<div class="sign">${img.stamp ? `<img alt="Stamp" src="${dataUri(img.stamp)}">` : ''}${img.signature ? `<img alt="Signature" src="${dataUri(img.signature)}">` : ''}<div class="muted">For ${esc(d.seller.name ?? '')}${d.signatory ? `<br>${esc(d.signatory)}` : ''}</div></div>`
        : '';
    default:
      return '';
  }
}
