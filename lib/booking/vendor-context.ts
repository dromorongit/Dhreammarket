import { getPrisma } from '@/lib/prisma'

/**
 * Vendor context resolution.
 *
 * Critical distinction between the two "vendor id" columns in the schema:
 *
 *   - Service.vendorId      -> the STORE id   (Service.store relation: fields [vendorId], references Store.id)
 *   - BookingSlot.vendorId  -> the USER id    (BookingSlot.vendor relation: fields [vendorId], references User.id)
 *   - Booking.vendorId      -> the USER id    (Booking.vendor relation: fields [vendorId], references User.id)
 *
 * getVendorContext resolves a vendor user to their store so callers can scope
 * Service lookups by storeId (Service.vendorId) while using the user id for
 * BookingSlot/Booking vendorId columns.
 */
export interface VendorContext {
  userId: string
  storeId: string
}

export async function getVendorContext(userId: string): Promise<VendorContext | null> {
  const store = await getPrisma().store.findUnique({
    where: { userId },
    select: { id: true },
  })

  if (!store) return null

  return { userId, storeId: store.id }
}
