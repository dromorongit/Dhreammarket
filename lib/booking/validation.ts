import { z } from 'zod'

export const createSlotSchema = z.object({
  serviceId: z.string().cuid('Invalid service ID'),
  startAt: z.string().datetime('Invalid start date/time'),
  endAt: z.string().datetime('Invalid end date/time'),
  capacity: z.number().int().positive('Capacity must be a positive integer').optional().default(1),
  price: z.number().int().positive('Price must be a positive integer (in pesewas)'),
  currency: z.string().length(3, 'Currency must be 3 characters').optional().default('GHS'),
  recurrenceRule: z.string().optional(),
  recurrenceEndAt: z.string().datetime('Invalid recurrence end date/time').optional(),
}).refine((data) => new Date(data.startAt) < new Date(data.endAt), {
  message: 'Start time must be before end time',
  path: ['startAt'],
}).refine((data) => {
  const durationMs = new Date(data.endAt).getTime() - new Date(data.startAt).getTime()
  const durationMinutes = durationMs / (1000 * 60)
  return durationMinutes >= 15
}, {
  message: 'Slot duration must be at least 15 minutes',
  path: ['endAt'],
}).refine((data) => {
  const durationMs = new Date(data.endAt).getTime() - new Date(data.startAt).getTime()
  const durationHours = durationMs / (1000 * 60 * 60)
  return durationHours <= 8
}, {
  message: 'Slot duration cannot exceed 8 hours',
  path: ['endAt'],
}).refine((data) => data.price >= 100, {
  message: 'Slot price must be at least 100 pesewas',
  path: ['price'],
})

export const updateSlotSchema = z.object({
  startAt: z.string().datetime('Invalid start date/time').optional(),
  endAt: z.string().datetime('Invalid end date/time').optional(),
  capacity: z.number().int().positive('Capacity must be a positive integer').optional(),
  price: z.number().int().positive('Price must be a positive integer (in pesewas)').optional(),
  currency: z.string().length(3, 'Currency must be 3 characters').optional(),
  status: z.enum(['AVAILABLE', 'FULLY_BOOKED', 'CANCELLED', 'PAST']).optional(),
  recurrenceRule: z.string().nullable().optional(),
  recurrenceEndAt: z.string().datetime('Invalid recurrence end date/time').nullable().optional(),
}).refine((data) => {
  if (data.startAt && data.endAt) {
    return new Date(data.startAt) < new Date(data.endAt)
  }
  return true
}, {
  message: 'Start time must be before end time',
  path: ['startAt'],
}).refine((data) => {
  if (data.startAt && data.endAt) {
    const durationMs = new Date(data.endAt).getTime() - new Date(data.startAt).getTime()
    const durationMinutes = durationMs / (1000 * 60)
    return durationMinutes >= 15
  }
  return true
}, {
  message: 'Slot duration must be at least 15 minutes',
  path: ['endAt'],
}).refine((data) => {
  if (data.price !== undefined) {
    return data.price >= 100
  }
  return true
}, {
  message: 'Slot price must be at least 100 pesewas',
  path: ['price'],
})

export const getSlotsQuerySchema = z.object({
  serviceId: z.string().cuid('Invalid service ID').optional(),
  vendorId: z.string().cuid('Invalid vendor ID').optional(),
  storeId: z.string().cuid('Invalid store ID').optional(),
  status: z.string().optional(),
  startAtFrom: z.string().datetime('Invalid start date/time').optional(),
  startAtTo: z.string().datetime('Invalid start date/time').optional(),
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
})

export const createBookingSchema = z.object({
  slotId: z.string().cuid('Invalid slot ID'),
  quantity: z.number().int().positive('Quantity must be a positive integer').optional().default(1),
  guestPhone: z.string().optional(),
  guestName: z.string().optional(),
  customerAddress: z.string().max(500, 'Address must be 500 characters or less').optional().nullable(),
  sourceProductId: z.string().cuid('Invalid product ID').optional().nullable(),
})

export const createManualBookingSchema = z.object({
  serviceId: z.string().cuid('Invalid service ID'),
  startAt: z.string().datetime('Invalid start date/time'),
  guestName: z.string().min(1, 'Guest name is required'),
  guestPhone: z.string().min(1, 'Guest phone is required'),
  guestEmail: z.string().email('Invalid email').nullable().optional(),
  source: z.enum(['WALK_IN', 'WHATSAPP']),
  notes: z.string().max(1000, 'Notes must be 1000 characters or less').optional(),
  amountPaidOffline: z.number().nonnegative('Amount paid offline must be non-negative').optional().default(0),
  override: z.boolean().optional().default(false),
})

export const getBookingsQuerySchema = z.object({
  customerId: z.string().cuid('Invalid customer ID').optional(),
  vendorId: z.string().cuid('Invalid vendor ID').optional(),
  storeId: z.string().cuid('Invalid store ID').optional(),
  serviceId: z.string().cuid('Invalid service ID').optional(),
  status: z.string().optional(),
  startAtFrom: z.string().datetime('Invalid from date/time').optional(),
  startAtTo: z.string().datetime('Invalid to date/time').optional(),
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
})

export const cancelBookingSchema = z.object({
  reason: z.string().max(500, 'Reason must be 500 characters or less').optional(),
})

export const transitionBookingSchema = z.object({
  action: z.enum([
    'confirm',
    'cancel',
    'complete',
    'check-in',
    'no-show',
    'reschedule',
    'dispute',
    'refund',
    'decline',
  ]),
  reason: z.string().max(500, 'Reason must be 500 characters or less').optional(),
  description: z.string().max(1000, 'Description must be 1000 characters or less').optional(),
  newSlotId: z.string().cuid('Invalid slot ID').optional(),
  preview: z.boolean().optional(),
})

export const verifyPaymentSchema = z.object({
  reference: z.string().min(1, 'Reference is required'),
})

export const webhookEventSchema = z.object({
  reference: z.string().min(1, 'Reference is required'),
  event: z.enum(['charge.success', 'charge.failed']),
})

export const serviceBookingConfigSchema = z.object({
  durationMins: z
    .number()
    .int('Duration must be a whole number')
    .min(15, 'Duration must be at least 15 minutes')
    .max(480, 'Duration cannot exceed 8 hours'),
  depositAmount: z
    .number()
    .nonnegative('Deposit must be non-negative')
    .optional()
    .default(0),
  locationType: z.enum(['AT_VENDOR', 'AT_CUSTOMER', 'ONLINE']).default('AT_VENDOR'),
  serviceArea: z.string().max(500, 'Service area must be 500 characters or less').optional().nullable(),
  travelFee: z.number().nonnegative('Travel fee must be non-negative').optional().default(0),
  bufferMins: z
    .number()
    .int('Buffer must be a whole number')
    .min(0, 'Buffer must be non-negative')
    .max(480, 'Buffer cannot exceed 8 hours')
    .optional()
    .default(15),
  bookingMode: z.enum(['INSTANT', 'REQUEST']).default('INSTANT'),
})

export type ServiceBookingConfigInput = z.infer<typeof serviceBookingConfigSchema>

const timeStringSchema = z.string().regex(/^([01]?[0-9]|2[0-3]):[0-5][0-9]$/, 'Time must be in HH:MM format (24-hour)')

export const createAvailabilityRuleSchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6, 'Day of week must be 0-6 (0=Sunday)'),
  startTime: timeStringSchema,
  endTime: timeStringSchema,
}).refine((data) => {
  const [startHours, startMinutes] = data.startTime.split(':').map(Number)
  const [endHours, endMinutes] = data.endTime.split(':').map(Number)
  const startTotal = startHours * 60 + startMinutes
  const endTotal = endHours * 60 + endMinutes
  return startTotal < endTotal
}, {
  message: 'Start time must be before end time',
  path: ['startTime'],
})

export const updateAvailabilityRuleSchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6).optional(),
  startTime: timeStringSchema.optional(),
  endTime: timeStringSchema.optional(),
  isActive: z.boolean().optional(),
}).refine((data) => {
  if (data.startTime && data.endTime) {
    const [startHours, startMinutes] = data.startTime.split(':').map(Number)
    const [endHours, endMinutes] = data.endTime.split(':').map(Number)
    const startTotal = startHours * 60 + startMinutes
    const endTotal = endHours * 60 + endMinutes
    return startTotal < endTotal
  }
  return true
}, {
  message: 'Start time must be before end time',
  path: ['startTime'],
})

export const getAvailabilityRulesQuerySchema = z.object({
  serviceId: z.string().cuid('Invalid service ID'),
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(100).optional().default(50),
})

export const createBlockedDateSchema = z.object({
  date: z.string().datetime('Invalid date'),
  reason: z.string().max(500, 'Reason must be 500 characters or less').optional(),
  isRecurring: z.boolean().optional().default(false),
})

export const updateBlockedDateSchema = z.object({
  date: z.string().datetime('Invalid date').optional(),
  reason: z.string().max(500, 'Reason must be 500 characters or less').optional(),
  isRecurring: z.boolean().optional(),
})

export const getBlockedDatesQuerySchema = z.object({
  serviceId: z.string().cuid('Invalid service ID'),
  from: z.string().datetime('Invalid from date').optional(),
  to: z.string().datetime('Invalid to date').optional(),
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(100).optional().default(50),
})

export type CreateSlotInput = z.infer<typeof createSlotSchema>
export type UpdateSlotInput = z.infer<typeof updateSlotSchema>
export type GetSlotsQueryInput = z.infer<typeof getSlotsQuerySchema>
export type CreateBookingInput = z.infer<typeof createBookingSchema>
export type GetBookingsQueryInput = z.infer<typeof getBookingsQuerySchema>
export type CancelBookingInput = z.infer<typeof cancelBookingSchema>
export type TransitionBookingInput = z.infer<typeof transitionBookingSchema>
export type VerifyPaymentInput = z.infer<typeof verifyPaymentSchema>
export type WebhookEventInput = z.infer<typeof webhookEventSchema>
export type CreateAvailabilityRuleInput = z.infer<typeof createAvailabilityRuleSchema>
export type UpdateAvailabilityRuleInput = z.infer<typeof updateAvailabilityRuleSchema>
export type GetAvailabilityRulesQueryInput = z.infer<typeof getAvailabilityRulesQuerySchema>
export type CreateBlockedDateInput = z.infer<typeof createBlockedDateSchema>
export type UpdateBlockedDateInput = z.infer<typeof updateBlockedDateSchema>
export type GetBlockedDatesQueryInput = z.infer<typeof getBlockedDatesQuerySchema>
export type CreateManualBookingInput = z.infer<typeof createManualBookingSchema>