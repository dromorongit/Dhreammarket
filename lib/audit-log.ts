import { getPrisma } from './prisma'
import { logError } from './logger'

export type EntityType = 'USER' | 'VENDOR' | 'SESSION' | 'PRODUCT' | 'SERVICE' | 'ORDER' | 'ORDER_ITEM' | 'SUPPORT_TICKET'   | 'RESTOCK_ORDER' | 'PURCHASE_ORDER' | 'KYC_APPLICATION' | 'INVENTORY' | 'SYSTEM' | 'PAYMENT_METHOD' | 'ADDRESS' | 'SERVICE_CATEGORY' | 'SUBSCRIPTION' | 'VENDOR_PAYOUT_METHOD' | 'SUPPORT_DOCUMENT' | 'AVAILABILITY_RULE' | 'BLOCKED_DATE' | 'BOOKING_SLOT' | 'BOOKING'

export type AuditAction = 
  | 'VENDOR_APPROVED' | 'VENDOR_REJECTED' | 'USER_SUSPENDED' | 'USER_REACTIVATED' | 'ACCOUNT_DEACTIVATED' | 'ACCOUNT_DELETE_REQUESTED' | 'LOGOUT_ALL_DEVICES' | 'SESSION_REVOKED' | 'ORDER_CANCELLED' | 'ORDER_REFUNDED' | 'ORDER_REFUND_REQUESTED'   | 'PRODUCT_REMOVED' | 'SUPPORT_TICKET_UPDATED' | 'KYC_APPROVED' | 'KYC_REJECTED' | 'KYC_REVOKED' | 'KYC_SUBMITTED' | 'ADMIN_VERIFIED'
  | 'PRODUCT_CREATED' | 'PRODUCT_UPDATED' | 'PRODUCT_DELETED' | 'INVENTORY_UPDATED' | 'RESTOCK_ORDER_CREATED' | 'RESTOCK_ORDER_UPDATED' | 'PURCHASE_ORDER_CREATED' | 'PURCHASE_ORDER_UPDATED' | 'STORE_PROFILE_UPDATED'
  | 'SUPPORT_TICKET_CREATED' | 'PROFILE_UPDATED'
  | 'SUPPORT_AI_V2_CHAT' | 'SUPPORT_FEEDBACK_RECEIVED'
  | 'SUPPORT_DOCUMENT_CREATED' | 'SUPPORT_DOCUMENT_EDITED' | 'SUPPORT_DOCUMENT_APPROVED' | 'SUPPORT_DOCUMENT_PUBLISHED' | 'SUPPORT_DOCUMENT_RETIRED' | 'SUPPORT_DOCUMENT_SELF_APPROVAL_OVERRIDE'
  | 'PAYMENT_CONFIRMED' | 'PAYMENT_FAILED' | 'PAYMENT_REINITIATED' | 'PAYMENT_SUCCESSFUL' | 'INVENTORY_CONSUMED' | 'INVENTORY_ALLOCATED' | 'STOCK_RESERVED' | 'STOCK_RELEASED'
  | 'MANUAL_ORDER_CREATED' | 'MANUAL_ORDER_PRICE_OVERRIDDEN' | 'MANUAL_ORDER_DELIVERY_COST_UPDATED'
  | 'VENDOR_BADGE_ASSIGNED' | 'VENDOR_BADGE_UPDATED' | 'VENDOR_BADGE_REMOVED' | 'VENDOR_RESUBMITTED'
  | 'PASSWORD_CHANGED' | 'PASSWORD_RESET_REQUESTED' | 'PASSWORD_RESET_COMPLETED' | 'ADMIN_PASSWORD_RESET' | 'APPLICATION_CREATED'
  | 'PAYMENT_METHOD_CREATED' | 'PAYMENT_METHOD_UPDATED' | 'PAYMENT_METHOD_DELETED' | 'PAYMENT_METHOD_SET_DEFAULT'
  | 'VENDOR_PAYOUT_METHOD_CREATED' | 'VENDOR_PAYOUT_METHOD_UPDATED' | 'VENDOR_PAYOUT_METHOD_DELETED' | 'VENDOR_PAYOUT_METHOD_SET_DEFAULT'
  | 'SERVICE_CREATED' | 'SERVICE_UPDATED' | 'SERVICE_DELETED' | 'SERVICE_TOGGLED' | 'SERVICE_FEATURED'
  | 'SERVICE_CATEGORY_CREATED' | 'SERVICE_CATEGORY_UPDATED' | 'SERVICE_CATEGORY_DELETED' | 'SERVICE_CATEGORIES_REORDERED'
  | 'MANUAL_PAYMENT_PROCESSED' | 'SUBSCRIPTIONS_EXPIRED'   | 'PAYOUT_CREATED' | 'PAYOUT_STATUS_UPDATED' | 'PAYOUT_DELETED'
  | 'AUDIT_LOG_PURGED'
  | 'HOLIDAY_LIST_UPDATED'
  | 'DELIVERY_CONFIRMED' | 'DELIVERY_CONFIRMED_ADMIN'
  | 'ORDER_DELETED' | 'ORDER_DELETE_REFUSED'
  | 'AVAILABILITY_RULE_CREATED' | 'AVAILABILITY_RULE_UPDATED' | 'AVAILABILITY_RULE_DELETED'
  | 'BLOCKED_DATE_CREATED' | 'BLOCKED_DATE_UPDATED' | 'BLOCKED_DATE_DELETED'
  | 'DISPUTE_OPENED' | 'DISPUTE_RESOLVED'
  | 'MANUAL_BOOKING_OVERRIDE'
  | 'PAYMENT_MARKED_REFUNDED'
  | 'PAYMENT_RESERVATION_RELEASED'

interface AuditLogData {
  userId: string | null
  userRole: string
  action: AuditAction
  entityType: EntityType
  entityId?: string | null
  beforeData?: any
  afterData?: any
  ipAddress?: string | null
  userAgent?: string | null
}

export async function createAuditLog(data: AuditLogData): Promise<void> {
  try {
    await getPrisma().auditLog.create({
      data: {
        userId: data.userId,
        userRole: data.userRole,
        action: data.action,
        entityType: data.entityType,
        entityId: data.entityId || null,
        beforeData: data.beforeData || null,
        afterData: data.afterData || null,
        ipAddress: data.ipAddress || null,
        userAgent: data.userAgent || null,
      },
    })
  } catch (error) {
    logError('Failed to create audit log', error)
  }
}

export function captureBeforeAfter(before: any, after: any): { beforeData: any; afterData: any } {
  const sanitizeData = (data: any): any => {
    if (!data) return null
    const result: any = {}
    for (const key of Object.keys(data)) {
      if (data[key] !== undefined) {
        result[key] = data[key]
      }
    }
    return Object.keys(result).length > 0 ? result : null
  }

  return {
    beforeData: sanitizeData(before),
    afterData: sanitizeData(after),
  }
}

export function getEntityChanges(before: any, after: any): string[] {
  if (!before || !after) return []

  const changes: string[] = []
  const allKeys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)]))

  for (const key of allKeys) {
    const beforeVal = before[key]
    const afterVal = after[key]
    if (JSON.stringify(beforeVal) !== JSON.stringify(afterVal)) {
      changes.push(key)
    }
  }

  return changes
}

export async function getAuditLogs(params: {
  page?: number
  limit?: number
  action?: string
  entityType?: string
  userId?: string
  dateFrom?: Date
  dateTo?: Date
  search?: string
}) {
  const { page = 1, limit = 50, action, entityType, userId, dateFrom, dateTo, search } = params
  const skip = (page - 1) * limit

  const where: any = {}

  if (action) {
    where.action = action
  }

  if (entityType) {
    where.entityType = entityType
  }

  if (userId) {
    where.userId = userId
  }

  if (dateFrom || dateTo) {
    where.createdAt = {}
    if (dateFrom) {
      where.createdAt.gte = dateFrom
    }
    if (dateTo) {
      where.createdAt.lte = dateTo
    }
  }

  if (search) {
    where.OR = [
      { user: { email: { contains: search, mode: 'insensitive' } } },
      { user: { profile: { firstName: { contains: search, mode: 'insensitive' } } } },
      { user: { profile: { lastName: { contains: search, mode: 'insensitive' } } } },
    ]
  }

  const [logs, total] = await Promise.all([
    getPrisma().auditLog.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: 'desc' },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            role: true,
            profile: {
              select: {
                firstName: true,
                lastName: true,
              },
            },
          },
        },
      },
    }),
    getPrisma().auditLog.count({ where }),
  ])

  return {
    logs,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  }
}