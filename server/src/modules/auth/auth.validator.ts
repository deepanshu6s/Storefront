import { z } from 'zod';

export const registerBodySchema = z.strictObject({
  email: z.string().trim().email().max(254),
  // Never trim or truncate passwords — NFC normalization, Unicode code-point count,
  // UTF-8 byte ceiling (512B), and blocklist checks run authoritatively in validatePasswordPolicy().
  // Allow generous transport ceiling (2048 UTF-16 code units) so multi-byte / combining inputs
  // receive the exact policy error code rather than a premature UTF-16 length rejection.
  password: z.string().max(2048),
  fullName: z.string().trim().min(1).max(120),
});

export const loginBodySchema = z.strictObject({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(2048),
});

export type RegisterBody = z.infer<typeof registerBodySchema>;
export type LoginBody = z.infer<typeof loginBodySchema>;
