import { z } from 'zod';
import { isValidIndianStateCode } from '../../shared/indianStates.js';

export const createVendorApplicationBodySchema = z.strictObject({
  proposedStoreName: z.string().trim().min(2).max(100),
  businessEmail: z.string().trim().email().max(254),
  originStateCode: z
    .string()
    .trim()
    .toUpperCase()
    .refine(isValidIndianStateCode, 'Must be a valid 2-letter Indian state or UT code.'),
  description: z.string().trim().min(10).max(1000),
});

export type CreateVendorApplicationBody = z.infer<typeof createVendorApplicationBodySchema>;
