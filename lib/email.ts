import { getPrisma } from '@/lib/prisma'
import { SITE_URL } from '@/lib/site-config'

const BREVO_API_KEY = process.env.BREVO_API_KEY
const SENDER_EMAIL = process.env.BREVO_SENDER_EMAIL || 'support@dhreamarket.com'
const SENDER_NAME = process.env.BREVO_SENDER_NAME || 'Dhream Market'

function getAppUrl(): string {
  return SITE_URL
}

interface EmailParams {
  to: string
  subject: string
  htmlContent: string
  textContent?: string
  replyTo?: string
  emailType?: string
  retryPayload?: any
}

type FailedEmailStatus = 'PENDING' | 'RETRYING' | 'FAILED_PERMANENTLY' | 'RESOLVED' | 'NOT_RETRYABLE'

const SECRET_EMAIL_TYPES = new Set(['EMAIL_VERIFICATION', 'PASSWORD_RESET'])

export const NOT_RETRYABLE_ERROR = 'This email contains a one-time code or link and cannot be resent. Ask the customer to request a new one.'

const MAX_RETRY_ATTEMPTS = 5

async function persistFailedEmail(
  emailType: string,
  params: EmailParams,
  error: unknown
): Promise<void> {
    try {
      const prisma = getPrisma()
      let errorMessage = error instanceof Error ? error.message : String(error)
      // Never let the email body or reset link leak into the stored error message.
      const bodyFragments = [params.htmlContent, params.textContent].filter(
        (fragment): fragment is string => Boolean(fragment)
      )
      for (const fragment of bodyFragments) {
        errorMessage = errorMessage.split(fragment).join('[redacted]')
      }
      errorMessage = errorMessage.slice(0, 500)

      const isSecret = SECRET_EMAIL_TYPES.has(emailType)
      const data: any = {
        recipient_email: params.to,
        email_type: emailType,
        payload: isSecret
          ? { redacted: true }
          : params.retryPayload ?? {
            to: params.to,
            subject: params.subject,
            htmlContent: params.htmlContent,
            textContent: params.textContent,
            replyTo: params.replyTo,
          },
        error_message: errorMessage,
        status: isSecret ? 'NOT_RETRYABLE' : 'PENDING',
        attempt_count: isSecret ? 0 : 1,
      }
      if (!isSecret) {
        data.last_attempt_at = new Date()
      }

      await prisma.failedEmail.create({ data })
    } catch (persistError) {
    console.error('[Email] Failed to persist failed email record:', persistError)
  }
}

export async function sendEmail({ to, subject, htmlContent, textContent, replyTo, emailType, retryPayload }: EmailParams) {
  if (!BREVO_API_KEY) {
    console.log(`[Email Mock] Would send to ${to}: ${subject}`)
    return { success: false, reason: 'Brevo API key not configured' }
  }

  try {
    const emailPayload: any = {
      sender: { email: SENDER_EMAIL, name: SENDER_NAME },
      to: [{ email: to }],
      subject,
      htmlContent,
      textContent: textContent || htmlContent.replace(/<[^>]*>/g, ''),
    }

    if (replyTo) {
      emailPayload.replyTo = { email: replyTo }
    }

    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': BREVO_API_KEY,
      },
      body: JSON.stringify(emailPayload),
    })

    if (response.ok) {
      console.log(`Email sent successfully to ${to}`)
      return { success: true }
    } else {
      const errorText = await response.text()
      console.error('Brevo API error:', errorText)
      if (emailType) {
        await persistFailedEmail(emailType, { to, subject, htmlContent, textContent, replyTo, emailType, retryPayload }, errorText)
      }
      return { success: false, error: errorText }
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    console.error('Error sending email:', error)
    if (emailType) {
      await persistFailedEmail(emailType, { to, subject, htmlContent, textContent, replyTo, emailType, retryPayload }, error)
    }
    return { success: false, error }
  }
}

export interface RetryResult {
  success: boolean
  error?: string
}

export async function retryFailedEmail(failedEmail: {
  id: string
  recipient_email: string
  email_type: string
  payload: any
  attempt_count: number
  status: string
}): Promise<RetryResult> {
  if (failedEmail.status === 'NOT_RETRYABLE') {
    return { success: false, error: NOT_RETRYABLE_ERROR }
  }

  const payload = failedEmail.payload
  if (!payload || !payload.to || !payload.subject || !payload.htmlContent) {
    return { success: false, error: 'Invalid payload for retry' }
  }

  try {
    const result = await sendEmail({
      to: payload.to,
      subject: payload.subject,
      htmlContent: payload.htmlContent,
      textContent: payload.textContent,
      replyTo: payload.replyTo,
      emailType: failedEmail.email_type,
    })

    const prisma = getPrisma()
    if (result.success) {
      await prisma.failedEmail.update({
        where: { id: failedEmail.id },
        data: {
          status: 'RESOLVED',
          resolved_at: new Date(),
          attempt_count: failedEmail.attempt_count + 1,
          last_attempt_at: new Date(),
        }
      })
      return { success: true }
    } else {
      const newAttemptCount = failedEmail.attempt_count + 1
      const isPermanent = newAttemptCount >= MAX_RETRY_ATTEMPTS
      await prisma.failedEmail.update({
        where: { id: failedEmail.id },
        data: {
          status: isPermanent ? 'FAILED_PERMANENTLY' : 'PENDING',
          attempt_count: newAttemptCount,
          last_attempt_at: new Date(),
        }
      })
      return { success: false, error: result.error ? String(result.error) : undefined }
    }
  } catch (error) {
    const prisma = getPrisma()
    const newAttemptCount = failedEmail.attempt_count + 1
    const isPermanent = newAttemptCount >= MAX_RETRY_ATTEMPTS
    await prisma.failedEmail.update({
      where: { id: failedEmail.id },
      data: {
        status: isPermanent ? 'FAILED_PERMANENTLY' : 'PENDING',
        attempt_count: newAttemptCount,
        last_attempt_at: new Date(),
      }
    })
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
}

// Base email template wrapper for consistent styling
export function getEmailTemplate(content: string, footerText = '') {
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Dhream Market</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f8f9fa;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f8f9fa; padding: 20px 0;">
      <tr>
        <td align="center">
          <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; background-color: #ffffff; border-radius: 8px; box-shadow: 0 1px 3px rgba(0,0,0,0.1);">
            <!-- Header -->
            <tr>
              <td style="padding: 24px; border-bottom: 1px solid #e5e7eb;">
                <h1 style="margin: 0; font-size: 24px; font-weight: 600; color: #1a1a2e;">Dhream Market</h1>
                <p style="margin: 4px 0 0 0; font-size: 14px; color: #6b7280;">The Smart Commerce Ecosystem</p>
              </td>
            </tr>
            <!-- Content -->
            <tr>
              <td style="padding: 32px 24px;">
                ${content}
              </td>
            </tr>
            <!-- Footer -->
            <tr>
              <td style="padding: 24px; border-top: 1px solid #e5e7eb; background-color: #f9fafb; border-radius: 0 0 8px 8px;">
                <p style="margin: 0; font-size: 12px; color: #6b7280; text-align: center;">
                  ${footerText || 'This is an automated message from Dhream Market. Please do not reply to this email.'}
                </p>
                <p style="margin: 8px 0 0 0; font-size: 12px; color: #9ca3af; text-align: center;">
                  &copy; 2026 Dhream Market. All rights reserved.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
  `
}

// Order confirmation email - refined
export async function sendOrderConfirmationEmail(
  customerEmail: string,
  customerName: string,
  orderId: string,
  total: number,
  currency: string
) {
  const subject = `Order Confirmed - #${orderId.slice(0, 8)}`
  const content = `
    <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #1a1a2e;">Thank you for your order!</h2>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Dear ${customerName},</p>
    <p style="margin: 0 0 24px 0; font-size: 16px; color: #374151;">Your order has been confirmed and is being processed. Here are the details:</p>
    <table style="width: 100%; border-collapse: collapse; margin: 0 0 24px 0;">
      <tr>
        <td style="padding: 12px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: 600; color: #374151;">Order ID</td>
        <td style="padding: 12px; border: 1px solid #e5e7eb; color: #1a1a2e;">#${orderId.slice(0, 8)}</td>
      </tr>
      <tr>
        <td style="padding: 12px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: 600; color: #374151;">Total Amount</td>
        <td style="padding: 12px; border: 1px solid #e5e7eb; color: #1a1a2e; font-weight: 600;">${currency} ${total.toFixed(2)}</td>
      </tr>
      <tr>
        <td style="padding: 12px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: 600; color: #374151;">Status</td>
        <td style="padding: 12px; border: 1px solid #e5e7eb;"><span style="background-color: #dbeafe; color: #1d4ed8; padding: 4px 8px; border-radius: 4px; font-size: 12px; font-weight: 500;">Processing</span></td>
      </tr>
    </table>
    <p style="margin: 0; font-size: 14px; color: #6b7280;">We'll notify you when your order is shipped. You can track your order status in your account.</p>
  `
  const htmlContent = getEmailTemplate(content, 'Questions? Contact us at support@dhreamarket.com')
  
  return sendEmail({
    to: customerEmail,
    subject,
    htmlContent,
    textContent: `Dear ${customerName}, your order #${orderId.slice(0, 8)} has been confirmed. Total: ${currency} ${total.toFixed(2)}. Thank you for shopping with Dhream Market!`,
    emailType: 'ORDER_CONFIRMATION',
    retryPayload: { customerEmail, customerName, orderId, total, currency },
  })
}

// Payment confirmation email - refined
export async function sendPaymentConfirmationEmail(
  customerEmail: string,
  customerName: string,
  orderId: string,
  amount: number,
  currency: string
) {
  const subject = `Payment Successful - #${orderId.slice(0, 8)}`
  const content = `
    <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #1a1a2e;">Payment Confirmed!</h2>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Dear ${customerName},</p>
    <p style="margin: 0 0 24px 0; font-size: 16px; color: #374151;">Your payment has been processed successfully. Your order is now being prepared.</p>
    <table style="width: 100%; border-collapse: collapse; margin: 0 0 24px 0;">
      <tr>
        <td style="padding: 12px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: 600; color: #374151;">Order ID</td>
        <td style="padding: 12px; border: 1px solid #e5e7eb; color: #1a1a2e;">#${orderId.slice(0, 8)}</td>
      </tr>
      <tr>
        <td style="padding: 12px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: 600; color: #374151;">Amount Paid</td>
        <td style="padding: 12px; border: 1px solid #e5e7eb; color: #1a1a2e; font-weight: 600;">${currency} ${amount.toFixed(2)}</td>
      </tr>
      <tr>
        <td style="padding: 12px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: 600; color: #374151;">Payment Status</td>
        <td style="padding: 12px; border: 1px solid #e5e7eb;"><span style="background-color: #dcfce7; color: #16a34a; padding: 4px 8px; border-radius: 4px; font-size: 12px; font-weight: 500;">Paid</span></td>
      </tr>
    </table>
    <p style="margin: 0; font-size: 14px; color: #6b7280;">Thank you for shopping with Dhream Market!</p>
  `
  const htmlContent = getEmailTemplate(content, 'Questions? Contact us at support@dhreamarket.com')
  
  return sendEmail({
    to: customerEmail,
    subject,
    htmlContent,
    textContent: `Payment of ${currency} ${amount.toFixed(2)} for order #${orderId.slice(0, 8)} has been confirmed. Thank you!`,
    emailType: 'PAYMENT_CONFIRMATION',
    retryPayload: { customerEmail, customerName, orderId, amount, currency },
  })
}

// Order status update email - refined
export async function sendOrderStatusUpdateEmail(
  customerEmail: string,
  customerName: string,
  orderId: string,
  newStatus: string,
  deadline?: Date | null,
  orderItemIds?: string[]
) {
  const statusMessages: Record<string, string> = {
    PROCESSING: 'Your order is being prepared by the vendor.',
    SHIPPED: 'Your order has been shipped and is on its way.',
    DELIVERED: 'Your order has been delivered.',
    COMPLETED: 'Your order is complete. Thank you for shopping with us!',
    CANCELLED: 'Your order has been cancelled. Refunds follow the cancellation policy: free within 1 hour of payment confirmation if the order has not shipped; after the first hour and before shipment a GHS 5 fee applies; no cancellation once the vendor ships; Paystack\'s processing fee is not refunded.'
  }
  
  let statusMessage = statusMessages[newStatus] || 'Your order status has been updated.'
    let deadlineHtml = ''
    if (newStatus === 'DELIVERED' && deadline) {
      const deadlineStr = new Date(deadline).toISOString()
      const reportUrl = orderItemIds && orderItemIds.length > 0
        ? `${SITE_URL}/dashboard/customer/returns/new?${orderItemIds.map(id => `orderItemId=${encodeURIComponent(id)}`).join('&')}&reason=${encodeURIComponent('NOT_RECEIVED')}`
        : `${SITE_URL}/dashboard/customer/returns`
    deadlineHtml = `
      <p style="margin: 0 0 16px 0; font-size: 14px; color: #6b7280;">You can confirm delivery or report "I didn't receive this" before <strong>${deadlineStr}</strong>. After that the order auto-confirms and the seller is paid.</p>
      <p style="margin: 0 0 24px 0;">
        <a href="${reportUrl}" style="background:#0891b2;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:600;font-size:14px;display:inline-block;">Report “I didn’t receive this”</a>
      </p>
    `
    statusMessage = statusMessage + ' You have until ' + deadlineStr + ' to report "I didn\'t receive this" before the order auto-confirms.'
  }
  
  const statusColors: Record<string, string> = {
    PROCESSING: '#1d4ed8',
    SHIPPED: '#7c3aed',
    DELIVERED: '#0891b2',
    COMPLETED: '#16a34a',
    CANCELLED: '#dc2626'
  }
  
  const statusBg: Record<string, string> = {
    PROCESSING: '#dbeafe',
    SHIPPED: '#ede9fe',
    DELIVERED: '#cffafe',
    COMPLETED: '#dcfce7',
    CANCELLED: '#fee2e2'
  }

  const subject = `Order Update - #${orderId.slice(0, 8)}`
  const content = `
    <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #1a1a2e;">Order Status Update</h2>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Dear ${customerName},</p>
    <p style="margin: 0 0 24px 0; font-size: 16px; color: #374151;">${statusMessage}</p>
    ${deadlineHtml}
    <table style="width: 100%; border-collapse: collapse; margin: 0 0 24px 0;">
      <tr>
        <td style="padding: 12px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: 600; color: #374151;">Order ID</td>
        <td style="padding: 12px; border: 1px solid #e5e7eb; color: #1a1a2e;">#${orderId.slice(0, 8)}</td>
      </tr>
      <tr>
        <td style="padding: 12px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: 600; color: #374151;">New Status</td>
        <td style="padding: 12px; border: 1px solid #e5e7eb;">
          <span style="background-color: ${statusBg[newStatus] || '#f3f4f6'}; color: ${statusColors[newStatus] || '#374151'}; padding: 4px 8px; border-radius: 4px; font-size: 12px; font-weight: 500;">${newStatus}</span>
        </td>
      </tr>
    </table>
    <p style="margin: 0; font-size: 14px; color: #6b7280;">Thank you for shopping with Dhream Market!</p>
  `
  const htmlContent = getEmailTemplate(content, 'Questions? Contact us at support@dhreamarket.com')
  
  return sendEmail({
    to: customerEmail,
    subject,
    htmlContent,
    textContent: `Your order #${orderId.slice(0, 8)} status is now: ${newStatus}. ${statusMessages[newStatus] || ''}`,
    emailType: 'ORDER_STATUS_UPDATE',
    retryPayload: { customerEmail, customerName, orderId, newStatus },
  })
}

// Review submitted confirmation email - refined
export async function sendReviewConfirmationEmail(
  customerEmail: string,
  customerName: string,
  productName: string,
  rating: number
) {
  const stars = '★'.repeat(rating) + '☆'.repeat(5 - rating)
  const subject = 'Thank you for your review!'
  const content = `
    <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #1a1a2e;">Thank You for Your Review!</h2>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Dear ${customerName},</p>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Thank you for reviewing <strong style="color: #1a1a2e;">${productName}</strong>!</p>
    <div style="margin: 24px 0; padding: 16px; background-color: #f9fafb; border-radius: 8px; text-align: center;">
      <p style="margin: 0; font-size: 32px; color: #f59e0b;">${stars}</p>
      <p style="margin: 8px 0 0 0; font-size: 14px; color: #6b7280;">${rating} out of 5 stars</p>
    </div>
    <p style="margin: 0; font-size: 14px; color: #6b7280;">Your feedback helps other customers make informed decisions and helps vendors improve their products.</p>
  `
  const htmlContent = getEmailTemplate(content)
  
   return sendEmail({
     to: customerEmail,
     subject,
     htmlContent,
     textContent: `Thank you for reviewing ${productName}! Your rating: ${rating} stars. Your feedback helps other customers!`,
     emailType: 'REVIEW_CONFIRMATION',
     retryPayload: { customerEmail, customerName, productName, rating },
    })
  }

// Email verification OTP email
export async function sendEmailVerificationEmail(
  userEmail: string,
  userName: string,
  otp: string,
  expiresAt: Date
) {
  const expiryMinutes = Math.ceil((new Date(expiresAt).getTime() - Date.now()) / (1000 * 60))
  
  const subject = 'Your Dhream Market Verification Code'
  const content = `
    <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #1a1a2e;">Verify Your Email</h2>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Dear ${userName},</p>
    <p style="margin: 0 0 24px 0; font-size: 16px; color: #374151;">Thank you for registering with Dhream Market! Please use the verification code below to verify your email address:</p>
    
    <div style="background-color: #f3f4f6; border-radius: 8px; padding: 24px; text-align: center; margin: 24px 0;">
      <span style="font-size: 36px; font-weight: 700; letter-spacing: 8px; color: #1a1a2e; font-family: 'Courier New', monospace;">${otp}</span>
    </div>
    
    <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 16px; margin: 24px 0; border-radius: 0 8px 8px 0;">
      <p style="margin: 0; font-size: 14px; color: #92400e;">
        <strong>Important:</strong> This code will expire in ${expiryMinutes} minute(s). For security reasons, this code can only be used once.
      </p>
    </div>
    
    <p style="margin: 24px 0 0 0; font-size: 14px; color: #6b7280;">
      If you didn't create an account with us, please ignore this email.
    </p>
    
    <p style="margin: 16px 0 0 0; font-size: 14px; color: #6b7280;">
      Didn't receive the code? You can request a new one from the verification page.
    </p>
  `
  const htmlContent = getEmailTemplate(content, 'If you need assistance, contact our support team at support@dhreamarket.com')
  
  return sendEmail({
    to: userEmail,
    subject,
    htmlContent,
    textContent: `Your Dhream Market verification code is: ${otp}. This code expires in ${expiryMinutes} minute(s).`,
    emailType: 'EMAIL_VERIFICATION',
    retryPayload: { userEmail, userName, expiresAt },
  })
}

// Password reset email - professional elite design
export async function sendPasswordResetEmail(
  customerEmail: string,
  customerName: string,
  selector: string,
  secretToken: string,
  expiresAt: Date
) {
  const resetUrl = `${getAppUrl()}/reset-password/${selector}/${secretToken}`
  const expiryHours = Math.ceil((new Date(expiresAt).getTime() - Date.now()) / (1000 * 60 * 60))
  
  const subject = 'Reset Your Dhream Market Password'
  const content = `
    <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #1a1a2e;">Reset Your Password</h2>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Dear ${customerName},</p>
    <p style="margin: 0 0 24px 0; font-size: 16px; color: #374151;">We received a request to reset your password for your Dhream Market account. Click the button below to create a new password:</p>
    
    <table style="width: 100%; border-collapse: collapse; margin: 24px 0;">
      <tr>
        <td align="center">
          <a href="${resetUrl}" 
             style="display: inline-block; background: linear-gradient(135deg, #1a1a2e 0%, #2d3561 100%); color: #ffffff; padding: 14px 32px; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 16px; box-shadow: 0 4px 12px rgba(26, 26, 46, 0.3);">
            Reset Password
          </a>
        </td>
      </tr>
    </table>
    
    <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 16px; margin: 24px 0; border-radius: 0 8px 8px 0;">
      <p style="margin: 0; font-size: 14px; color: #92400e;">
        <strong>Important:</strong> This link will expire in ${expiryHours} hour(s). For security reasons, this link can only be used once.
      </p>
    </div>
    
    <p style="margin: 24px 0 0 0; font-size: 14px; color: #6b7280;">
      If you didn't request a password reset, please ignore this email. Your account will remain secure.
    </p>
  `
  const htmlContent = getEmailTemplate(content, 'If you need assistance, contact our support team at support@dhreamarket.com')
  
  return sendEmail({
    to: customerEmail,
    subject,
    htmlContent,
    textContent: `Reset your Dhream Market password by visiting: ${resetUrl}. This link expires in ${expiryHours} hour(s).`,
    emailType: 'PASSWORD_RESET',
    retryPayload: { customerEmail, customerName, expiresAt },
  })
}

// Password reset email initiated by an administrator (wording does not assume the user requested it)
export async function sendAdminInitiatedPasswordResetEmail(
  customerEmail: string,
  customerName: string,
  selector: string,
  secretToken: string,
  expiresAt: Date
) {
  const resetUrl = `${getAppUrl()}/reset-password/${selector}/${secretToken}`
  const expiryHours = Math.ceil((new Date(expiresAt).getTime() - Date.now()) / (1000 * 60 * 60))
  
  const subject = 'Your Dhream Market Password Has Been Reset by an Administrator'
  const content = `
    <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #1a1a2e;">Password Reset Initiated by an Administrator</h2>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Dear ${customerName},</p>
    <p style="margin: 0 0 24px 0; font-size: 16px; color: #374151;">An administrator has initiated a password reset for your Dhream Market account. Click the button below to create a new password:</p>
    
    <table style="width: 100%; border-collapse: collapse; margin: 24px 0;">
      <tr>
        <td align="center">
          <a href="${resetUrl}" 
             style="display: inline-block; background: linear-gradient(135deg, #1a1a2e 0%, #2d3561 100%); color: #ffffff; padding: 14px 32px; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 16px; box-shadow: 0 4px 12px rgba(26, 26, 46, 0.3);">
            Create New Password
          </a>
        </td>
      </tr>
    </table>
    
    <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 16px; margin: 24px 0; border-radius: 0 8px 8px 0;">
      <p style="margin: 0; font-size: 14px; color: #92400e;">
        <strong>Important:</strong> This link will expire in ${expiryHours} hour(s). For security reasons, this link can only be used once.
      </p>
    </div>
    
    <p style="margin: 24px 0 0 0; font-size: 14px; color: #6b7280;">
      If you did not expect this reset, please contact our support team immediately at support@dhreamarket.com to secure your account.
    </p>
  `
  const htmlContent = getEmailTemplate(content, 'If you need assistance, contact our support team at support@dhreamarket.com')
  
  return sendEmail({
    to: customerEmail,
    subject,
    htmlContent,
    textContent: `An administrator has initiated a password reset for your Dhream Market account. Create a new password by visiting: ${resetUrl}. This link expires in ${expiryHours} hour(s).`,
    emailType: 'PASSWORD_RESET',
    retryPayload: { customerEmail, customerName, expiresAt },
  })
}

// Payment failed notification email
export async function sendPaymentFailedEmail(
  customerEmail: string,
  customerName: string,
  orderId: string
) {
  const subject = `Payment Failed - Order #${orderId.slice(0, 8)}`
  const content = `
    <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #1a1a2e;">Payment Could Not Be Completed</h2>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Dear ${customerName},</p>
    <p style="margin: 0 0 24px 0; font-size: 16px; color: #374151;">Your payment could not be completed and your order was not placed. If you were charged, please contact our support team for assistance.</p>
    <table style="width: 100%; border-collapse: collapse; margin: 0 0 24px 0;">
      <tr>
        <td style="padding: 12px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: 600; color: #374151;">Order Reference</td>
        <td style="padding: 12px; border: 1px solid #e5e7eb; color: #1a1a2e;">#${orderId.slice(0, 8)}</td>
      </tr>
    </table>
    <p style="margin: 0; font-size: 14px; color: #6b7280;">If you have any questions, contact us at support@dhreamarket.com</p>
  `
  const htmlContent = getEmailTemplate(content, 'Questions? Contact us at support@dhreamarket.com')

  return sendEmail({
    to: customerEmail,
    subject,
    htmlContent,
    textContent: `Your payment for order #${orderId.slice(0, 8)} could not be completed. If you were charged, contact support@dhreamarket.com`,
    emailType: 'PAYMENT_FAILED',
    retryPayload: { customerEmail, customerName, orderId },
  })
}

// Verification status email
export async function sendVerificationStatusEmail(
  customerEmail: string,
  customerName: string,
  status: string,
  storeName: string
) {
  const statusConfig: Record<string, { subject: string; message: string; color: string; bg: string }> = {
    APPROVED: {
      subject: 'Verification Approved',
      message: 'Congratulations! Your verification application has been approved. Your store is now verified on Dhream Market.',
      color: '#16a34a',
      bg: '#dcfce7'
    },
    REJECTED: {
      subject: 'Verification Rejected',
      message: 'Your verification application has been rejected. Please review the feedback in your dashboard and submit a new application if needed.',
      color: '#dc2626',
      bg: '#fee2e2'
    },
    CHANGES_REQUESTED: {
      subject: 'Changes Requested for Verification',
      message: 'Our team has reviewed your verification application and requested some changes. Please log in to your dashboard to see the details and update your application.',
      color: '#d97706',
      bg: '#fef3c7'
    },
    REVOKED: {
      subject: 'Verification Revoked',
      message: 'Your store verification has been revoked. Please contact our support team if you believe this is an error or to discuss reinstatement.',
      color: '#dc2626',
      bg: '#fee2e2'
    }
  }

  const config = statusConfig[status] || statusConfig['REJECTED']
  const subject = `${config.subject} - ${storeName}`

  const content = `
    <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #1a1a2e;">${config.subject}</h2>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Dear ${customerName},</p>
    <p style="margin: 0 0 24px 0; font-size: 16px; color: #374151;">${config.message}</p>
    <table style="width: 100%; border-collapse: collapse; margin: 0 0 24px 0;">
      <tr>
        <td style="padding: 12px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: 600; color: #374151;">Store Name</td>
        <td style="padding: 12px; border: 1px solid #e5e7eb; color: #1a1a2e;">${storeName}</td>
      </tr>
      <tr>
        <td style="padding: 12px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: 600; color: #374151;">Status</td>
        <td style="padding: 12px; border: 1px solid #e5e7eb;">
          <span style="background-color: ${config.bg}; color: ${config.color}; padding: 4px 8px; border-radius: 4px; font-size: 12px; font-weight: 500;">${status}</span>
        </td>
      </tr>
    </table>
    <p style="margin: 0; font-size: 14px; color: #6b7280;">You can view your verification status in your vendor dashboard.</p>
  `
  const htmlContent = getEmailTemplate(content, 'Questions? Contact us at support@dhreamarket.com')

  return sendEmail({
    to: customerEmail,
    subject,
    htmlContent,
    textContent: `${config.message} Store: ${storeName}. Status: ${status}.`,
    emailType: 'VERIFICATION_STATUS',
    retryPayload: { customerEmail, customerName, status, storeName },
  })
}

// Password changed notification email
export async function sendPasswordChangedEmail(
  customerEmail: string,
  customerName: string
) {
  const subject = 'Your Dhream Market Password Was Changed'
  const content = `
    <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #1a1a2e;">Password Changed Successfully</h2>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Dear ${customerName},</p>
    <p style="margin: 0 0 24px 0; font-size: 16px; color: #374151;">Your password has been changed successfully. If you made this change, no further action is required.</p>
    
    <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 16px; margin: 24px 0; border-radius: 0 8px 8px 0;">
      <p style="margin: 0; font-size: 14px; color: #92400e;">
        <strong>Important:</strong> If you did not change your password, please contact our support team immediately or use the forgot password feature to secure your account.
      </p>
    </div>
    
    <p style="margin: 24px 0 0 0; font-size: 14px; color: #6b7280;">
      Thank you for using Dhream Market.
    </p>
  `
  const htmlContent = getEmailTemplate(content, 'If you need assistance, contact our support team at support@dhreamarket.com')
  
  return sendEmail({
    to: customerEmail,
    subject,
    htmlContent,
    textContent: `Your Dhream Market password was changed successfully. If you did not make this change, please contact support immediately.`,
    emailType: 'PASSWORD_CHANGED',
    retryPayload: { customerEmail, customerName },
  })
}

/**
 * Refund confirmation email.
 *
 * recordFulfillmentEvent('REFUNDED') does NOT send a customer email:
 * EMAIL_TEMPLATES['REFUNDED'] is null in lib/fulfillment-events.ts, so that
 * path only records the fulfillment event plus an in-app
 * 'ORDER_STATUS_UPDATED' notification titled 'Refunded'. Keeping
 * EMAIL_TEMPLATES['REFUNDED'] null means this function is the ONLY customer
 * refund email in the refund flow - no duplicate emails.
 */
export async function sendRefundConfirmationEmail(
  customerEmail: string,
  customerName: string,
  orderId: string,
  amount: number,
  currency: string = 'GHS'
) {
  const formattedAmount = new Intl.NumberFormat('en-GH', {
    style: 'currency',
    currency,
  }).format(amount)

  const subject = `Refund Processed - Order #${orderId.slice(0, 8)}`
  const content = `
    <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #1a1a2e;">Refund Processed</h2>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Dear ${customerName},</p>
    <p style="margin: 0 0 24px 0; font-size: 16px; color: #374151;">A refund of <strong>${formattedAmount}</strong> has been processed for your order.</p>
    <table style="width: 100%; border-collapse: collapse; margin: 0 0 24px 0;">
      <tr>
        <td style="padding: 12px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: 600; color: #374151;">Order Reference</td>
        <td style="padding: 12px; border: 1px solid #e5e7eb; color: #1a1a2e;">#${orderId.slice(0, 8)}</td>
      </tr>
      <tr>
        <td style="padding: 12px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: 600; color: #374151;">Refunded Amount</td>
        <td style="padding: 12px; border: 1px solid #e5e7eb; color: #1a1a2e;">${formattedAmount}</td>
      </tr>
    </table>
    <p style="margin: 0 0 12px 0; font-size: 14px; color: #6b7280;">Dhream Market processes refunds within 24 hours after approval. Time for the refund to reach your account depends on your payment provider.</p>
    <p style="margin: 0; font-size: 14px; color: #6b7280;">If you have any questions, contact us at support@dhreamarket.com</p>
  `
  const htmlContent = getEmailTemplate(content, 'Questions? Contact us at support@dhreamarket.com')

  return sendEmail({
    to: customerEmail,
    subject,
    htmlContent,
    textContent: `A refund of ${formattedAmount} has been processed for your order #${orderId.slice(0, 8)}. Dhream Market processes refunds within 24 hours after approval. Time for the refund to reach your account depends on your payment provider.`,
    emailType: 'REFUND',
    retryPayload: { customerEmail, customerName, orderId },
  })
}

// Vendor daily summary email.
export async function sendVendorDailySummaryEmail(
  to: string,
  vendorName: string,
  summary: string
) {
  const subject = 'Your daily sales summary'
  const lines = summary
    .split('\n')
    .map(
      (line) =>
        `<li style="margin: 0 0 8px 0; font-size: 16px; color: #374151;">${line}</li>`
    )
    .join('')
  const content = `
    <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 600; color: #1a1a2e;">Daily Sales Summary</h2>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Dear ${vendorName},</p>
    <p style="margin: 0 0 16px 0; font-size: 16px; color: #374151;">Here is your sales summary for today:</p>
    <ul style="margin: 0 0 24px 0; padding-left: 20px; color: #374151;">
      ${lines}
    </ul>
    <p style="margin: 0 0 24px 0; font-size: 16px; color: #374151;">View full details in your dashboard:</p>
    <table style="width: 100%; border-collapse: collapse; margin: 0 0 24px 0;">
      <tr>
        <td align="center">
          <a href="${SITE_URL}/dashboard/vendor/sales" style="display: inline-block; background: linear-gradient(135deg, #1a1a2e 0%, #2d3561 100%); color: #ffffff; padding: 14px 32px; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 16px;">
            View Sales Summary
          </a>
        </td>
      </tr>
    </table>
    <p style="margin: 0; font-size: 14px; color: #6b7280;">You can turn off the daily summary email in your dashboard Settings under Notification Preferences.</p>
  `
  const htmlContent = getEmailTemplate(content, 'Questions? Contact us at support@dhreamarket.com')

  return sendEmail({
    to,
    subject,
    htmlContent,
    textContent: `Dear ${vendorName},\n\nHere is your daily sales summary:\n${summary}\n\nView it in your dashboard: ${SITE_URL}/dashboard/vendor/sales\n\nYou can turn off the daily summary email in Settings > Notification Preferences.`,
    emailType: 'DAILY_SUMMARY',
    retryPayload: { to, vendorName, summary },
  })
}