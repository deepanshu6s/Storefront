import { describe, expect, it } from 'vitest';
import { formatInrPaise } from '../src/design-system/currency';

describe('formatInrPaise (BigInt-safe en-IN)', () => {
  it('formats standard INR amounts with Indian grouping', () => {
    expect(formatInrPaise('0')).toBe('₹0.00');
    expect(formatInrPaise('5')).toBe('₹0.05');
    expect(formatInrPaise('125000')).toBe('₹1,250.00');
    expect(formatInrPaise('1234567890')).toBe('₹1,23,45,678.90');
  });

  it('preserves precision above Number.MAX_SAFE_INTEGER', () => {
    expect(formatInrPaise('900719925474099300')).toBe('₹9,00,71,99,25,47,40,993.00');
    expect(formatInrPaise(99999999999999999n)).toBe('₹99,99,99,99,99,99,999.99');
  });

  it('formats negative clawback amounts accurately', () => {
    expect(formatInrPaise('-25050')).toBe('-₹250.50');
  });

  it('rejects non-integer inputs', () => {
    expect(() => formatInrPaise('12.50')).toThrow();
    expect(() => formatInrPaise('abc')).toThrow();
  });
});
