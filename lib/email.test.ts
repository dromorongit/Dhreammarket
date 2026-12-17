import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest'

const mocks = vi.hoisted(() => ({
  failedEmailCreate: vi.fn(),
  failedEmailUpdate: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    failedEmail: {
      create: mocks.failedEmailCreate,
      update: mocks.failedEmailUpdate,
    },
  }),
}))

let emailMod: any
let sendEmail: any
let retryFailedEmail: any
let sendEmailVerificationEmail: any
let sendPasswordResetEmail: any
let sendAdminInitiatedPasswordResetEmail: any
let sendOrderStatusUpdateEmail: any
let NOT_RETRYABLE_ERROR: any

const originalEnv = process.env.BREVO_API_KEY
const originalFetch = global.fetch

beforeAll(async () => {
  // BREVO_API_KEY is captured as a module-level const in lib/email.ts, so it
  // must be set before the module is first evaluated.
  process.env.BREVO_API_KEY = 'test-key'
  emailMod = await import('@/lib/email')
  sendEmail = emailMod.sendEmail
  retryFailedEmail = emailMod.retryFailedEmail
  sendEmailVerificationEmail = emailMod.sendEmailVerificationEmail
  sendPasswordResetEmail = emailMod.sendPasswordResetEmail
  sendAdminInitiatedPasswordResetEmail = emailMod.sendAdminInitiatedPasswordResetEmail
  sendOrderStatusUpdateEmail = emailMod.sendOrderStatusUpdateEmail
  NOT_RETRYABLE_ERROR = emailMod.NOT_RETRYABLE_ERROR
})

function failingFetch(errorText = 'smtp error') {
  return vi.fn(() => Promise.resolve(new Response(errorText, { status: 400 })) as unknown as typeof global.fetch)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.failedEmailCreate.mockResolvedValue({})
  mocks.failedEmailUpdate.mockResolvedValue({})
})

afterEach(() => {
  process.env.BREVO_API_KEY = originalEnv
  global.fetch = originalFetch
})

describe('persistFailedEmail redaction (via sendEmail)', () => {
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60)

  it('EMAIL_VERIFICATION failure stores {redacted:true}, NOT_RETRYABLE, attempt_count 0, no sentinels', async () => {
    global.fetch = failingFetch() as unknown as typeof global.fetch

    await sendEmailVerificationEmail('user@example.test', 'Ada', 'SENTINEL-OTP-123456', expiresAt)

    expect(mocks.failedEmailCreate).toHaveBeenCalledTimes(1)
    const data = mocks.failedEmailCreate.mock.calls[0][0].data as any
    expect(data.recipient_email).toBe('user@example.test')
    expect(data.email_type).toBe('EMAIL_VERIFICATION')
    expect(data.payload).toEqual({ redacted: true })
    expect(data.status).toBe('NOT_RETRYABLE')
    expect(data.attempt_count).toBe(0)

    const payloadJson = JSON.stringify(data.payload)
    expect(payloadJson).not.toContain('SENTINEL-OTP-123456')
    expect(payloadJson).not.toContain('SENTINEL-SECRET')
    expect(payloadJson).not.toContain('SENTINEL-SELECTOR')

    expect(String(data.error_message)).not.toContain('SENTINEL-OTP-123456')
    expect(String(data.error_message).length).toBeLessThanOrEqual(500)
  })

  it('sendPasswordResetEmail failure stores {redacted:true}, NOT_RETRYABLE, attempt_count 0, no sentinels', async () => {
    global.fetch = failingFetch() as unknown as typeof global.fetch

    await sendPasswordResetEmail('user@example.test', 'Ada', 'SENTINEL-SELECTOR', 'SENTINEL-SECRET', expiresAt)

    expect(mocks.failedEmailCreate).toHaveBeenCalledTimes(1)
    const data = mocks.failedEmailCreate.mock.calls[0][0].data as any
    expect(data.email_type).toBe('PASSWORD_RESET')
    expect(data.payload).toEqual({ redacted: true })
    expect(data.status).toBe('NOT_RETRYABLE')
    expect(data.attempt_count).toBe(0)
    expect(JSON.stringify(data.payload)).not.toContain('SENTINEL-SELECTOR')
    expect(JSON.stringify(data.payload)).not.toContain('SENTINEL-SECRET')
    expect(String(data.error_message).length).toBeLessThanOrEqual(500)
  })

  it('sendAdminInitiatedPasswordResetEmail failure stores {redacted:true}, NOT_RETRYABLE, attempt_count 0, no sentinels', async () => {
    global.fetch = failingFetch() as unknown as typeof global.fetch

    await sendAdminInitiatedPasswordResetEmail('user@example.test', 'Ada', 'SENTINEL-SELECTOR', 'SENTINEL-SECRET', expiresAt)

    expect(mocks.failedEmailCreate).toHaveBeenCalledTimes(1)
    const data = mocks.failedEmailCreate.mock.calls[0][0].data as any
    expect(data.email_type).toBe('PASSWORD_RESET')
    expect(data.payload).toEqual({ redacted: true })
    expect(data.status).toBe('NOT_RETRYABLE')
    expect(data.attempt_count).toBe(0)
    expect(JSON.stringify(data.payload)).not.toContain('SENTINEL-SELECTOR')
    expect(JSON.stringify(data.payload)).not.toContain('SENTINEL-SECRET')
  })

  it('ORDER_CONFIRMATION still stores its payload and stays PENDING', async () => {
    global.fetch = failingFetch() as unknown as typeof global.fetch

    await sendEmail({
      to: 'customer@example.test',
      subject: 'Order confirmed',
      htmlContent: '<p>hello</p>',
      textContent: 'hello',
      emailType: 'ORDER_CONFIRMATION',
      retryPayload: { customerEmail: 'customer@example.test', customerName: 'Ada', orderId: 'order_1', total: 100, currency: 'GHS' },
    })

    expect(mocks.failedEmailCreate).toHaveBeenCalledTimes(1)
    const data = mocks.failedEmailCreate.mock.calls[0][0].data as any
    expect(data.status).toBe('PENDING')
    expect(data.attempt_count).toBe(1)
    expect(data.payload).toEqual({
      customerEmail: 'customer@example.test',
      customerName: 'Ada',
      orderId: 'order_1',
      total: 100,
      currency: 'GHS',
    })
  })

  it('truncates error_message to 500 chars and never leaks the body or link', async () => {
    const htmlContent = '<p>Verify your code: SENTINEL-OTP-123456</p>'
    const longPrefix = 'x'.repeat(600)
    global.fetch = failingFetch(longPrefix + htmlContent) as unknown as typeof global.fetch

    await sendEmail({
      to: 'user@example.test',
      subject: 'Verify',
      htmlContent,
      textContent: 'text',
      emailType: 'EMAIL_VERIFICATION',
      retryPayload: { userEmail: 'user@example.test', userName: 'Ada', otp: 'SENTINEL-OTP-123456', expiresAt },
    })

    const data = mocks.failedEmailCreate.mock.calls[0][0].data as any
    expect(String(data.error_message).length).toBeLessThanOrEqual(500)
    expect(String(data.error_message)).not.toContain('SENTINEL-OTP-123456')
  })
})

describe('retryFailedEmail NOT_RETRYABLE guard', () => {
  it('never sends a NOT_RETRYABLE row and returns the cannot-resend error', async () => {
    global.fetch = (vi.fn(() => {
      throw new Error('must not be called')
    }) as unknown as typeof global.fetch)

    const result = await retryFailedEmail({
      id: 'fe_1',
      recipient_email: 'user@example.test',
      email_type: 'EMAIL_VERIFICATION',
      payload: { redacted: true },
      attempt_count: 0,
      status: 'NOT_RETRYABLE',
    })

    expect(result.success).toBe(false)
    expect(result.error).toBe(NOT_RETRYABLE_ERROR)
    expect(mocks.failedEmailUpdate).not.toHaveBeenCalled()
  })

  it('still retries a PENDING row normally', async () => {
    global.fetch = failingFetch() as unknown as typeof global.fetch

    const result = await retryFailedEmail({
      id: 'fe_2',
      recipient_email: 'customer@example.test',
      email_type: 'ORDER_CONFIRMATION',
      payload: { to: 'customer@example.test', subject: 'x', htmlContent: '<p>hi</p>' },
      attempt_count: 1,
      status: 'PENDING',
    })

    expect(result.success).toBe(false)
    expect(mocks.failedEmailUpdate).toHaveBeenCalledTimes(1)
  })
})

describe('sendOrderStatusUpdateEmail delivery button', () => {
  it('includes an "I didn’t receive this" button linked to the returns form with the order preselected', async () => {
    let captured: any
    global.fetch = ((async (_url: string, init: any) => {
      captured = JSON.parse(init.body as string)
      return new Response('{}', { status: 200 })
    }) as unknown as typeof global.fetch)

    await sendOrderStatusUpdateEmail('customer@example.test', 'Ada', 'order_1', 'DELIVERED', new Date('2026-10-25T12:00:00.000Z'), ['item_1'])

    expect(captured).toBeDefined()
    expect(captured.htmlContent).toContain("I didn't receive this")
    expect(captured.htmlContent).toContain('/dashboard/customer/returns/new?orderItemId=item_1&reason=NOT_RECEIVED')
    expect(captured.subject).toContain('Order Update')
  })

  it('falls back to the returns list when no order item is preselected', async () => {
    let captured: any
    global.fetch = ((async (_url: string, init: any) => {
      captured = JSON.parse(init.body as string)
      return new Response('{}', { status: 200 })
    }) as unknown as typeof global.fetch)

    await sendOrderStatusUpdateEmail('customer@example.test', 'Ada', 'order_1', 'DELIVERED', new Date('2026-10-25T12:00:00.000Z'))

    expect(captured).toBeDefined()
    expect(captured.htmlContent).toContain('/dashboard/customer/returns')
    expect(captured.htmlContent).not.toContain('orderItemId')
    expect(captured.subject).toContain('Order Update')
  })

  it('does not include the delivery button for non-delivered statuses', async () => {
    let captured: any
    global.fetch = ((async (_url: string, init: any) => {
      captured = JSON.parse(init.body as string)
      return new Response('{}', { status: 200 })
    }) as unknown as typeof global.fetch)

    await sendOrderStatusUpdateEmail('customer@example.test', 'Ada', 'order_1', 'SHIPPED')

    expect(captured).toBeDefined()
    expect(captured.htmlContent).not.toContain('/dashboard/customer/returns')
  })
})
