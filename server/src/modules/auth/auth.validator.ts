import { z } from 'zod';
import { PASSWORD_MAX_UTF8_BYTES, PASSWORD_MIN_CODE_POINTS } from './password.js';

export const registerBodySchema = z.strictObject({
  email: z.string().trim().email().max(254),
  // Never trim or truncate passwords — normalized NFC and policy-checked in password.ts.
  password: z.string().min(PASSWORD_MIN_CODE_POINTS).max(PASSWORD_MAX_UTF8_BYTES),
  fullName: z.string().trim().min(1).max(120),
});

export const loginBodySchema = z.strictObject({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(PASSWORD_MAX_UTF8_BYTES),
});

export type RegisterBody = z.infer<typeof registerBodySchema>;
export type LoginBody = z.infer<typeof loginBodySchema>;
