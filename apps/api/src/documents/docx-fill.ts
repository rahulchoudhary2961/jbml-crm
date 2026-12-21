import JSZip from 'jszip';

/**
 * Fills the merge fields of an uploaded DOCX template. A field is written {{field_name}}, as in email templates. Word often splits
 * one field over several runs ("{{cli", "ent_na", "me}}"), so the fields are found in the text of each paragraph as a whole and put
 * back into the run where the field starts. Values are escaped for XML; a line break in a value becomes a Word line break.
 * A field with no value becomes nothing, so no placeholder text is left in the file.
 */

const TOKEN = /\{\{([^{}]*)\}\}/g;
const T_NODE = /<w:t(\s[^>]*)?>([^<]*)<\/w:t>/g;

const unescapeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Characters XML 1.0 cannot hold.
// eslint-disable-next-line no-control-regex
const BAD_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

/** The merge fields written in a piece of WordprocessingML, lower-cased, without repeats. */
export function fieldsInXml(xml: string): string[] {
  const out: string[] = [];
  for (const p of xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []) {
    let text = '';
    for (const m of p.matchAll(T_NODE)) text += unescapeXml(m[2]);
    for (const m of text.matchAll(TOKEN)) {
      const k = m[1].trim().toLowerCase();
      if (k && !out.includes(k)) out.push(k);
    }
  }
  return out;
}

function fillParagraph(p: string, values: Record<string, string>): string {
  const nodes: { start: number; end: number; attrs: string; text: string }[] = [];
  for (const m of p.matchAll(T_NODE)) nodes.push({ start: m.index!, end: m.index! + m[0].length, attrs: m[1] ?? '', text: unescapeXml(m[2]) });
  if (nodes.length === 0) return p;
  const full = nodes.map((n) => n.text).join('');
  if (!TOKEN.test(full)) return p;
  TOKEN.lastIndex = 0;

  // Node boundaries in the joined text.
  const bounds: { from: number; to: number }[] = [];
  let at = 0;
  for (const n of nodes) {
    bounds.push({ from: at, to: at + n.text.length });
    at += n.text.length;
  }
  const out = nodes.map(() => '');
  const nodeOf = (pos: number) => {
    const i = bounds.findIndex((b, k) => pos >= b.from && (pos < b.to || k === bounds.length - 1));
    return i < 0 ? 0 : i;
  };
  let cursor = 0;
  const copy = (from: number, to: number) => {
    for (let pos = from; pos < to; ) {
      const i = nodeOf(pos);
      const stop = Math.min(to, bounds[i].to > pos ? bounds[i].to : to);
      out[i] += full.slice(pos, stop);
      pos = stop;
    }
  };
  for (const m of full.matchAll(TOKEN)) {
    const s = m.index!;
    copy(cursor, s);
    const key = m[1].trim().toLowerCase();
    out[nodeOf(s)] += `\u0001${key}\u0001`;
    cursor = s + m[0].length;
  }
  copy(cursor, full.length);

  let result = '';
  let last = 0;
  nodes.forEach((n, i) => {
    result += p.slice(last, n.start);
    last = n.end;
    const pieces = out[i].split('\u0001').map((piece, k) => (k % 2 === 1 ? (values[piece] ?? '').replace(BAD_XML, '') : piece));
    // Even pieces are literal text, odd ones were fields; only fields may carry line breaks.
    const attrs = / xml:space=/.test(n.attrs) ? n.attrs : `${n.attrs} xml:space="preserve"`;
    const text = out[i]
      .split('\u0001')
      .map((piece, k) => {
        const v = pieces[k];
        return k % 2 === 1 ? escapeXml(v).replace(/\r\n?|\n/g, `</w:t><w:br/><w:t${attrs}>`) : escapeXml(v);
      })
      .join('');
    result += `<w:t${attrs}>${text}</w:t>`;
  });
  return result + p.slice(last);
}

/** Fills the merge fields of one XML part. */
export function fillXml(xml: string, values: Record<string, string>): string {
  return xml.replace(/<w:p[ >][\s\S]*?<\/w:p>/g, (p) => fillParagraph(p, values));
}

const PARTS = /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/;

/** The fields used anywhere in a DOCX file. Throws when the file is not a DOCX. */
export async function docxFields(file: Buffer): Promise<string[]> {
  const zip = await openDocx(file);
  const out: string[] = [];
  for (const name of Object.keys(zip.files).filter((n) => PARTS.test(n))) {
    for (const f of fieldsInXml(await zip.files[name].async('string'))) if (!out.includes(f)) out.push(f);
  }
  return out;
}

export async function openDocx(file: Buffer): Promise<JSZip> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    throw new Error('That is not a DOCX file');
  }
  if (!zip.files['word/document.xml']) throw new Error('That is not a DOCX file');
  return zip;
}

/** The DOCX with every merge field filled. */
export async function fillDocx(file: Buffer, values: Record<string, string>): Promise<Buffer> {
  const zip = await openDocx(file);
  for (const name of Object.keys(zip.files).filter((n) => PARTS.test(n))) {
    zip.file(name, fillXml(await zip.files[name].async('string'), values));
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
