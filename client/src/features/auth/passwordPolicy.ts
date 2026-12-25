export const PASSWORD_MIN_CODE_POINTS = 15;
export const PASSWORD_MAX_UTF8_BYTES = 512;

export function normalizePasswordClient(raw: string): string {
  return raw.normalize('NFC');
}

export function countCodePointsClient(str: string): number {
  return Array.from(str).length;
}

export function getUtf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).length;
}

export function validatePasswordClient(raw: string): string | null {
  const normalized = normalizePasswordClient(raw);
  const bytes = getUtf8ByteLength(normalized);
  if (bytes > PASSWORD_MAX_UTF8_BYTES) {
    return `Password must not exceed ${PASSWORD_MAX_UTF8_BYTES} UTF-8 bytes.`;
  }
  const codePoints = countCodePointsClient(normalized);
  if (codePoints < PASSWORD_MIN_CODE_POINTS) {
    return `Password must be at least ${PASSWORD_MIN_CODE_POINTS} characters (currently ${codePoints}).`;
  }
  return null;
}
