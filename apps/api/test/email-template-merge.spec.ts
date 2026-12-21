import { describe, it, expect } from 'vitest';
import { cleanBody, cleanLine, dayText, istDay, mergeBody, mergeSubject, rupeeText, toHtml, tokensIn } from '../src/email-templates/merge.js';

/** The text rules of email templates (CRM-41): sanitising, merging, tidying, escaping, and Indian formats. */
describe('Email template text rules', () => {
  it('formats money and dates the Indian way', () => {
    expect(rupeeText(16788000)).toBe('₹1,67,880');
    expect(rupeeText('16788050')).toBe('₹1,67,880.50');
    expect(rupeeText(0)).toBe('₹0');
    expect(rupeeText(1234567800)).toBe('₹1,23,45,678');
    expect(rupeeText(null)).toBe('');
    expect(rupeeText('')).toBe('');
    expect(dayText('2026-03-05')).toBe('05 Mar 2026');
    expect(dayText('not a date')).toBe('');
    // 21:00 UTC on 31 Dec is already 1 Jan in India.
    expect(istDay(new Date('2026-12-31T21:00:00Z'))).toBe('01 Jan 2027');
  });

  it('strips markup when a body is saved, and keeps plain text with line breaks', () => {
    expect(cleanBody('Hi <b>there</b>\r\n<script>alert(1)</script>Line two<!-- x --><img src=x onerror=alert(1)>')).toBe('Hi there\nLine two');
    expect(cleanBody('<scr<script>ipt>alert(1)</scr</script>ipt>ok')).not.toMatch(/<script/i);
    expect(cleanBody('a < b and c > d')).toBe('a < b and c > d');
    expect(cleanBody('one\n\n\n\n\ntwo   \u0007')).toBe('one\n\ntwo');
    expect(cleanLine('  Quote <i>for</i>\n you ')).toBe('Quote for you');
  });

  it('finds merge fields whatever the spaces and capitals', () => {
    expect(tokensIn('Hi {{ Client_Name }}, {{deal_amount}} {{deal_amount}} {{}}')).toEqual(['client_name', 'deal_amount']);
  });

  it('leaves no placeholder behind, whether the field is empty, unknown or malformed', () => {
    const r = mergeBody('Hello {{client_name}}{{nope}}{{ }}, see {{ unknown field }}.', { client_name: 'Asha Rao' });
    expect(r.text).toBe('Hello Asha Rao, see.');
    expect(r.text).not.toContain('{{');
    expect(r.empty).toContain('nope');
  });

  it('tidies gaps: doubled spaces, a space before a comma, empty brackets, doubled commas', () => {
    expect(mergeBody('Dear {{client_name}}, hope all is well at {{company_name}} ({{city}}).', { client_name: '', company_name: 'Acme' }).text).toBe('Dear, hope all is well at Acme.');
    expect(mergeBody('Regards, {{my_name}}  of  {{company_name}}', { my_name: 'Ravi', company_name: '' }).text).toBe('Regards, Ravi of');
    expect(mergeBody('A {{x}}, {{y}}, B', {}).text).toBe('A, B');
  });

  it('drops a line whose fields were all empty and that is only a label or nothing', () => {
    const r = mergeBody('Hello\n{{deal_amount}}\nAmount: {{deal_amount}}\nDue: {{due}} (soon)\n\n\n{{x}}\n\nBye', { due: '' });
    expect(r.text).toBe('Hello\nDue: (soon)\n\nBye');
    expect(r.text).not.toMatch(/Amount/);
  });

  it('leaves lines with no merge fields exactly as typed', () => {
    expect(mergeBody('  Indented  line\n\n-- \nSig', {}).text).toBe('Indented  line\n\n-- \nSig');
  });

  it('removes markup from merged values and escapes them in the HTML form', () => {
    const r = mergeBody('Hi {{client_name}}', { client_name: '<script>alert(1)</script>Bob & "Co" <b>x</b>' });
    expect(r.text).toBe('Hi Bob & "Co" x');
    expect(toHtml(r.text)).toBe('Hi Bob &amp; &quot;Co&quot; x');
    expect(toHtml('<img src=x onerror=alert(1)>\nnext')).toBe('&lt;img src=x onerror=alert(1)&gt;<br>next');
  });

  it('does not expand a merge field that a value happens to contain, nor leave braces', () => {
    const r = mergeBody('Hi {{client_name}}', { client_name: '{{my_name}}', my_name: 'secret' }).text;
    expect(r).toBe('Hi my_name');
    expect(r).not.toContain('secret');
  });

  it('keeps a subject on one line and caps its length', () => {
    expect(mergeSubject('Quote for {{client_name}}', { client_name: 'A\nB' }).text).toBe('Quote for A B');
    expect(mergeSubject('{{client_name}}', { client_name: 'x'.repeat(500) }).text).toHaveLength(200);
    expect(mergeSubject('Re: {{x}}', {}).text).toBe('');
  });
});
