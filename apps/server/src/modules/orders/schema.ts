/** Request schemas shared by the staff and customer round routes. */
import { z } from 'zod';

const id = z.string().regex(/^\d{1,18}$/, 'must be a numeric id');

/** Pieces of one item a guest may order at once, and staff: a party may want more than 20. */
const GUEST_QTY = 20;
const STAFF_QTY = 999;
export const staffQty = z.number().int().min(1).max(STAFF_QTY);

const lineSchema = z
  .object({
    variantId: id,
    qty: z.number().int().min(1).max(GUEST_QTY),
    modifierOptionIds: z.array(id).max(20).default([]),
    notes: z.string().max(400).optional(),
    quotedUnitPrice: z
      .string()
      .regex(/^\d{1,9}(\.\d{1,2})?$/)
      .optional(),
  })
  .strict();

export const guestLinesSchema = z.array(lineSchema).min(1).max(30);
export const staffLinesSchema = z
  .array(lineSchema.extend({ qty: staffQty }))
  .min(1)
  .max(100);
