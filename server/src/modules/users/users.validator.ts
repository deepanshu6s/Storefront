import { z } from 'zod';
import {
  INDIAN_PHONE_REGEX,
  INDIAN_PIN_REGEX,
  isValidIndianStateCode,
} from '../../shared/indianStates.js';
import { PASSWORD_MAX_UTF8_BYTES, PASSWORD_MIN_CODE_POINTS } from '../auth/password.js';

export const uuidParamSchema = z.object({
  id: z.string().uuid(),
});

export const sessionIdParamSchema = z.object({
  sessionId: z.string().uuid(),
});

export const updateProfileBodySchema = z
  .strictObject({
    fullName: z.string().trim().min(1).max(120).optional(),
    currentPassword: z.string().min(1).max(PASSWORD_MAX_UTF8_BYTES).optional(),
    newPassword: z.string().min(PASSWORD_MIN_CODE_POINTS).max(PASSWORD_MAX_UTF8_BYTES).optional(),
  })
  .refine(
    (data) => data.fullName !== undefined || data.newPassword !== undefined,
    'Provide at least fullName or newPassword to update.',
  )
  .refine(
    (data) => data.newPassword === undefined || data.currentPassword !== undefined,
    'currentPassword is required when changing password.',
  );

export const createAddressBodySchema = z.strictObject({
  label: z.string().trim().min(1).max(40),
  recipientName: z.string().trim().min(1).max(120),
  line1: z.string().trim().min(1).max(200),
  line2: z.string().trim().max(200).nullable().optional(),
  city: z.string().trim().min(1).max(100),
  stateCode: z
    .string()
    .trim()
    .toUpperCase()
    .refine(isValidIndianStateCode, 'Must be a valid 2-letter Indian state or UT code.'),
  postalCode: z.string().trim().regex(INDIAN_PIN_REGEX, 'Must be a valid 6-digit Indian PIN code.'),
  countryCode: z.literal('IN').default('IN'),
  phone: z.string().trim().regex(INDIAN_PHONE_REGEX, 'Must be a valid Indian phone number.'),
  isDefault: z.boolean().optional(),
});

export const updateAddressBodySchema = z
  .strictObject({
    label: z.string().trim().min(1).max(40).optional(),
    recipientName: z.string().trim().min(1).max(120).optional(),
    line1: z.string().trim().min(1).max(200).optional(),
    line2: z.string().trim().max(200).nullable().optional(),
    city: z.string().trim().min(1).max(100).optional(),
    stateCode: z
      .string()
      .trim()
      .toUpperCase()
      .refine(isValidIndianStateCode, 'Must be a valid 2-letter Indian state or UT code.')
      .optional(),
    postalCode: z
      .string()
      .trim()
      .regex(INDIAN_PIN_REGEX, 'Must be a valid 6-digit Indian PIN code.')
      .optional(),
    countryCode: z.literal('IN').optional(),
    phone: z
      .string()
      .trim()
      .regex(INDIAN_PHONE_REGEX, 'Must be a valid Indian phone number.')
      .optional(),
    isDefault: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, 'At least one field must be provided.');

export type UpdateProfileBody = z.infer<typeof updateProfileBodySchema>;
export type CreateAddressBody = z.infer<typeof createAddressBodySchema>;
export type UpdateAddressBody = z.infer<typeof updateAddressBodySchema>;
