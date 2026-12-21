#!/usr/bin/env npx tsx

import crypto from 'crypto'
import { readFileSync } from 'fs'
import { resolve } from 'path'

interface SimulateOptions {
  url: string
  secret: string
  event: string
  reference: string
  amount?: number
  currency?: string
  status?: string
  transactionReference?: string
  metadata?: Record<string, any>
}

function printUsage() {
  console.log(`
Usage: npx tsx scripts/simulate-paystack-webhook.ts [options]

Options:
  --url <url>                    Target webhook URL (default: http://localhost:3000/api/webhooks/paystack)
  --secret <secret>              Paystack secret key for signing (default: from PAYSTACK_SECRET_KEY env)
  --event <event>                Event type (default: charge.success)
  --reference <reference>        Transaction reference (default: BKG_TEST123)
  --amount <amount>              Amount in pesewas (default: 100000)
  --currency <currency>          Currency code (default: GHS)
  --status <status>              Payment status (default: success)
  --transaction-reference <ref>  Transaction reference for refund events
  --metadata <json>              Metadata JSON string
  --help                         Show this help

Examples:
  # Simulate charge.success for a booking
  npx tsx scripts/simulate-paystack-webhook.ts --event charge.success --reference BKG_ABC123

  # Simulate charge.success with custom amount/currency
  npx tsx scripts/simulate-paystack-webhook.ts --event charge.success --reference BKG_ABC123 --amount 50000 --currency GHS

  # Simulate refund.processed
  npx tsx scripts/simulate-paystack-webhook.ts --event refund.processed --transaction-reference paystack_ref_1 --amount 100000

  # Simulate failed payment
  npx tsx scripts/simulate-paystack-webhook.ts --event charge.success --reference BKG_ABC123 --status failed
`)
  process.exit(1)
}

function parseArgs(): SimulateOptions {
  const args = process.argv.slice(2)
  const options: SimulateOptions = {
    url: 'http://localhost:3000/api/webhooks/paystack',
    secret: process.env.PAYSTACK_SECRET_KEY || 'sk_test_webhook_route_key_0002',
    event: 'charge.success',
    reference: 'BKG_TEST123',
    amount: 100000,
    currency: 'GHS',
    status: 'success',
  }

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    switch (arg) {
      case '--url':
        options.url = args[++i]
        break
      case '--secret':
        options.secret = args[++i]
        break
      case '--event':
        options.event = args[++i]
        break
      case '--reference':
        options.reference = args[++i]
        break
      case '--amount':
        options.amount = parseInt(args[++i], 10)
        break
      case '--currency':
        options.currency = args[++i]
        break
      case '--status':
        options.status = args[++i]
        break
      case '--transaction-reference':
        options.transactionReference = args[++i]
        break
      case '--metadata':
        try {
          options.metadata = JSON.parse(args[++i])
        } catch {
          console.error('Invalid JSON for --metadata')
          process.exit(1)
        }
        break
      case '--help':
      case '-h':
        printUsage()
        break
      default:
        console.error(`Unknown option: ${arg}`)
        printUsage()
    }
  }

  return options
}

function buildPayload(options: SimulateOptions): string {
  const baseData: Record<string, any> = {}

  if (options.event.startsWith('refund.')) {
    baseData.id = Math.floor(Math.random() * 1000000)
    baseData.transaction_reference = options.transactionReference || options.reference
    baseData.status = options.status
    baseData.amount = options.amount
    baseData.currency = options.currency
    baseData.created_at = new Date().toISOString()
  } else {
    baseData.reference = options.reference
    baseData.status = options.status
    baseData.amount = options.amount
    baseData.currency = options.currency
    baseData.paid_at = new Date().toISOString()
    baseData.channel = 'card'
    baseData.fees = Math.round(options.amount * 0.015)
    baseData.metadata = options.metadata || { type: 'booking', bookingId: 'booking_1' }
    if (options.transactionReference) {
      baseData.transaction_reference = options.transactionReference
    }
  }

  const payload = JSON.stringify({
    event: options.event,
    data: baseData,
  })

  return payload
}

async function sendWebhook(url: string, payload: string, secret: string) {
  const signature = crypto.createHmac('sha512', secret).update(payload).digest('hex')

  console.log(`Sending ${JSON.parse(payload).event} to ${url}`)
  console.log(`Reference: ${JSON.parse(payload).data.reference || JSON.parse(payload).data.transaction_reference}`)
  console.log(`Signature: ${signature.slice(0, 16)}...`)

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-paystack-signature': signature,
      },
      body: payload,
    })

    const responseText = await response.text()
    console.log(`\nResponse (${response.status}):`)
    try {
      console.log(JSON.stringify(JSON.parse(responseText), null, 2))
    } catch {
      console.log(responseText)
    }

    return response.status
  } catch (error) {
    console.error('Error sending webhook:', error)
    process.exit(1)
  }
}

async function main() {
  const options = parseArgs()

  if (!options.secret) {
    console.error('Error: PAYSTACK_SECRET_KEY not set and no --secret provided')
    process.exit(1)
  }

  const payload = buildPayload(options)
  await sendWebhook(options.url, payload, options.secret)
}

main()