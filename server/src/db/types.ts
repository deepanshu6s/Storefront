import type { Pool, PoolClient } from 'pg';

export type Queryable = Pool | PoolClient;

export const CURRENCY_INR = 'INR' as const;
const MINOR_UNITS_PATTERN = /^\d+$/;

export function parseMinorUnits(value: string | bigint, fieldName = 'amount_minor'): bigint {
  if (typeof value === 'bigint') {
    if (value < 0n) {
      throw new Error(`${fieldName} must be a non-negative integer`);
    }
    return value;
  }
  if (!MINOR_UNITS_PATTERN.test(value)) {
    throw new Error(`${fieldName} must be a base-10 non-negative integer string`);
  }
  return BigInt(value);
}

export function serializeMinorUnits(value: bigint): string {
  if (value < 0n) {
    throw new Error('Cannot serialize negative minor units as unsigned paise string');
  }
  return value.toString(10);
}

export function parsePgBigInt(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error('Unsafe integer encountered when converting DB value to BigInt');
    }
    return BigInt(value);
  }
  if (!/^-?\d+$/.test(value)) {
    throw new Error(`Invalid BIGINT string from PostgreSQL: ${value}`);
  }
  return BigInt(value);
}

/**
 * Deterministic half-up integer paise tax calculation (OD-08 demonstration model).
 * Zero floating-point math.
 */
export function calculateDemoTaxMinor(taxableAmountMinor: bigint, rateBps: number): bigint {
  if (taxableAmountMinor < 0n) {
    throw new Error('taxableAmountMinor must be non-negative');
  }
  if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps > 10000) {
    throw new Error('rateBps must be an integer between 0 and 10000');
  }
  return (taxableAmountMinor * BigInt(rateBps) + 5000n) / 10000n;
}

/**
 * Deterministic intra-state split where SGST absorbs any 1-paise remainder,
 * guaranteeing cgstMinor + sgstMinor === totalTaxMinor.
 */
export function splitIntraStateTax(totalTaxMinor: bigint): {
  cgstMinor: bigint;
  sgstMinor: bigint;
} {
  if (totalTaxMinor < 0n) {
    throw new Error('totalTaxMinor must be non-negative');
  }
  const cgstMinor = totalTaxMinor / 2n;
  const sgstMinor = totalTaxMinor - cgstMinor;
  return { cgstMinor, sgstMinor };
}

/**
 * Configurable platform commission calculation (half-up integer paise).
 */
export function calculateCommissionMinor(subtotalMinor: bigint, commissionBps: number): bigint {
  return calculateDemoTaxMinor(subtotalMinor, commissionBps);
}
