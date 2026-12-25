import { describe, expect, it } from 'vitest';
import {
  calculateCommissionMinor,
  calculateDemoTaxMinor,
  parseMinorUnits,
  parsePgBigInt,
  serializeMinorUnits,
  splitIntraStateTax,
} from '../../src/db/types.js';

describe('INR paise BigInt helpers (OD-08)', () => {
  it('parses and serializes arbitrary-precision base-10 integer strings', () => {
    const large = '99999999999999999999';
    expect(serializeMinorUnits(parseMinorUnits(large))).toBe(large);
  });

  it('rejects floating-point, negative, and non-numeric strings', () => {
    expect(() => parseMinorUnits('12.50')).toThrow();
    expect(() => parseMinorUnits('-100')).toThrow();
    expect(() => parseMinorUnits('100INR')).toThrow();
  });

  it('converts PostgreSQL INT8 strings safely without Number precision loss', () => {
    expect(parsePgBigInt('9007199254740993')).toBe(9007199254740993n);
    expect(parsePgBigInt(null)).toBe(0n);
  });

  it('computes half-up demo tax accurately in integer paise', () => {
    expect(calculateDemoTaxMinor(10000n, 1800)).toBe(1800n);
    // 101 * 5% = 5.05 -> 5; 110 * 5% = 5.5 -> 6 (half-up)
    expect(calculateDemoTaxMinor(101n, 500)).toBe(5n);
    expect(calculateDemoTaxMinor(110n, 500)).toBe(6n);
  });

  it('splits odd intra-state tax so SGST absorbs the 1-paise remainder', () => {
    expect(splitIntraStateTax(101n)).toEqual({ cgstMinor: 50n, sgstMinor: 51n });
    expect(splitIntraStateTax(1800n)).toEqual({ cgstMinor: 900n, sgstMinor: 900n });
  });

  it('computes configurable platform commission in integer paise', () => {
    expect(calculateCommissionMinor(25000n, 1000)).toBe(2500n);
  });
});
