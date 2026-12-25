import { randomBytes } from 'node:crypto';

export function slugifyBase(input: string): string {
  const normalized = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return normalized.length > 0 ? normalized : 'store';
}

export function appendSlugSuffix(base: string, length = 6): string {
  const suffix = randomBytes(Math.ceil(length / 2))
    .toString('hex')
    .slice(0, length);
  return `${base}-${suffix}`;
}
