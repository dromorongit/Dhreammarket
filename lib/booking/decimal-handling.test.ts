import { describe, it, expect } from 'vitest'
import { Prisma } from '@prisma/client'
import {
  ghsToPesewas,
  pesewasToGhs,
  decimalToNumber,
} from './types'

describe('Decimal handling - non-mocked Prisma.Decimal tests', () => {
  describe('ghsToPesewas', () => {
    it('converts Prisma.Decimal GHS to pesewas', () => {
      const amount = new Prisma.Decimal('50.00')
      const result = ghsToPesewas(amount)
      expect(result).toBe(5000)
    })

    it('converts Prisma.Decimal with more precision', () => {
      const amount = new Prisma.Decimal('123.45')
      const result = ghsToPesewas(amount)
      expect(result).toBe(12345)
    })

    it('converts number GHS to pesewas', () => {
      const amount = 50.00
      const result = ghsToPesewas(amount)
      expect(result).toBe(5000)
    })

    it('converts string GHS to pesewas', () => {
      const amount = '75.50'
      const result = ghsToPesewas(amount)
      expect(result).toBe(7550)
    })

    it('handles zero', () => {
      const amount = new Prisma.Decimal(0)
      const result = ghsToPesewas(amount)
      expect(result).toBe(0)
    })

    it('handles decimal with trailing zeros', () => {
      const amount = new Prisma.Decimal('100.00')
      const result = ghsToPesewas(amount)
      expect(result).toBe(10000)
    })
  })

  describe('pesewasToGhs', () => {
    it('converts pesewas to Prisma.Decimal GHS', () => {
      const pesewas = 5000
      const result = pesewasToGhs(pesewas)
      expect(result).toBeInstanceOf(Prisma.Decimal)
      expect(result.toFixed(2)).toBe('50.00')
    })

    it('converts pesewas with decimal result', () => {
      const pesewas = 12345
      const result = pesewasToGhs(pesewas)
      expect(result.toFixed(2)).toBe('123.45')
    })

    it('handles zero', () => {
      const pesewas = 0
      const result = pesewasToGhs(pesewas)
      expect(result.toFixed(2)).toBe('0.00')
    })

    it('handles large amounts', () => {
      const pesewas = 99999999
      const result = pesewasToGhs(pesewas)
      expect(result.toFixed(2)).toBe('999999.99')
    })
  })

  describe('decimalToNumber', () => {
    it('converts Prisma.Decimal to number', () => {
      const amount = new Prisma.Decimal('123.45')
      const result = decimalToNumber(amount)
      expect(result).toBe(123.45)
      expect(typeof result).toBe('number')
    })

    it('returns number as-is', () => {
      const amount = 123.45
      const result = decimalToNumber(amount)
      expect(result).toBe(123.45)
    })

    it('converts string to number', () => {
      const amount = '75.50'
      const result = decimalToNumber(amount)
      expect(result).toBe(75.50)
    })

    it('handles zero', () => {
      const amount = new Prisma.Decimal(0)
      const result = decimalToNumber(amount)
      expect(result).toBe(0)
    })
  })

  describe('round-trip conversion', () => {
    it('ghsToPesewas -> pesewasToGhs preserves value', () => {
      const original = new Prisma.Decimal('99.99')
      const pesewas = ghsToPesewas(original)
      const converted = pesewasToGhs(pesewas)
      expect(converted.equals(original)).toBe(true)
    })

    it('pesewasToGhs -> ghsToPesewas preserves value', () => {
      const original = 12345
      const decimal = pesewasToGhs(original)
      const converted = ghsToPesewas(decimal)
      expect(converted).toBe(original)
    })

    it('multiple conversions preserve precision', () => {
      let amount = new Prisma.Decimal('100.00')
      for (let i = 0; i < 10; i++) {
        const pesewas = ghsToPesewas(amount)
        amount = pesewasToGhs(pesewas)
      }
      expect(amount.toFixed(2)).toBe('100.00')
    })
  })

  describe('Decimal arithmetic', () => {
    it('multiplies correctly', () => {
      const price = new Prisma.Decimal('50.00')
      const quantity = 3
      const total = price.mul(quantity)
      expect(total.toFixed(2)).toBe('150.00')
    })

    it('adds correctly', () => {
      const a = new Prisma.Decimal('50.00')
      const b = new Prisma.Decimal('25.50')
      const sum = a.add(b)
      expect(sum.toFixed(2)).toBe('75.50')
    })

    it('subtracts correctly', () => {
      const a = new Prisma.Decimal('100.00')
      const b = new Prisma.Decimal('30.25')
      const diff = a.sub(b)
      expect(diff.toFixed(2)).toBe('69.75')
    })

    it('divides correctly', () => {
      const a = new Prisma.Decimal('100.00')
      const b = new Prisma.Decimal('4')
      const quotient = a.div(b)
      expect(quotient.toFixed(2)).toBe('25.00')
    })

    it('compares correctly', () => {
      const a = new Prisma.Decimal('50.00')
      const b = new Prisma.Decimal('30.00')
      expect(a.gt(b)).toBe(true)
      expect(a.lt(b)).toBe(false)
      expect(a.gte(new Prisma.Decimal('50.00'))).toBe(true)
      expect(a.lte(new Prisma.Decimal('50.00'))).toBe(true)
    })
  })
})