import { describe, expect, it } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { buildUpdate, found, normalizePhone } from './db-helpers.js';

describe('normalizePhone', () => {
  it.each([
    ['9876543210', '+919876543210'],
    ['098765 43210', '+919876543210'],
    ['+91 98765-43210', '+919876543210'],
    ['919876543210', '+919876543210'],
  ])('%s -> %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it('rejects numbers that are not Indian lengths', () => {
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('449876543210')).toBeNull();
    expect(normalizePhone('')).toBeNull();
  });
});

describe('buildUpdate', () => {
  const allowed = ['name', 'price_in_paise'] as const;

  it('builds placeholders after the id parameter', () => {
    expect(buildUpdate({ price_in_paise: 500, name: 'A' }, allowed)).toEqual({
      fields: ['name = $2', 'price_in_paise = $3'],
      values: ['A', 500],
    });
  });

  it('skips undefined values', () => {
    expect(buildUpdate({ name: undefined }, allowed)).toEqual({ fields: [], values: [] });
  });

  it('rejects column names that are not allowed (SQL injection through keys)', () => {
    expect(() => buildUpdate({ 'name = name, price_in_paise': 1 }, allowed)).toThrow(
      BadRequestException
    );
    expect(() => buildUpdate({ tenant_id: 'x' }, allowed)).toThrow(BadRequestException);
  });
});

describe('found', () => {
  it('passes values through and 404s on empty', () => {
    expect(found(0)).toBe(0);
    expect(() => found(null, 'Lead')).toThrow(NotFoundException);
  });
});
