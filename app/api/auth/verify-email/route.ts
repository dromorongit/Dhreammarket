import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import bcrypt from 'bcryptjs'
import { generateToken } from '@/lib/auth'
import { isVendorOnboarded } from '@/lib/onboarding'
import { ensureFreeSubscription } from '@/lib/subscription/subscription-service'
import { creditInfluencerSignupBonus } from '@/lib/influencer/signup-bonus'
import { createInfluencerVendorTrial } from '@/lib/influencer/vendor-trial'
import { getInfluencerPerksConfig } from '@/lib/influencer/perks-config'
import { rateLimit } from '@/lib/rate-limit'
import { isEmailServiceEnabled } from '@/lib/feature-flags'
import { randomBytes } from 'crypto'
import { processReferralSignup } from '@/lib/loyalty/process-referral-signup'
import { isCrossSiteRequest } from '@/lib/request-origin'

export async function POST(request: NextRequest) {
  if (isCrossSiteRequest(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const rateLimitCheck = rateLimit('email-verification')(request)
  if (rateLimitCheck.success !== true) {
    return rateLimitCheck.response
  }

  const emailServiceEnabled = isEmailServiceEnabled()

  if (!emailServiceEnabled) {
    return NextResponse.json({ 
      message: 'Email verification is temporarily unavailable during maintenance. The verification code will remain valid for future use.'
    }, { status: 200 })
  }

  try {
    const { email, otp, marketingCode, influencerCode } = await request.json()

    if (!email || !otp) {
      return NextResponse.json({ error: 'Email and OTP are required' }, { status: 400 })
    }

    if (!/^\d{6}$/.test(otp)) {
      return NextResponse.json({ error: 'Invalid OTP format. Must be 6 digits.' }, { status: 400 })
    }

    const normalizedEmail = email.trim().toLowerCase()
    const resolvedMarketingCode = typeof marketingCode === 'string' && marketingCode.trim()
      ? marketingCode.trim()
      : null
    const resolvedInfluencerCode = typeof influencerCode === 'string' && influencerCode.trim()
      ? influencerCode.trim()
      : null

    const pendingReg = await getPrisma().pendingRegistration.findUnique({
      where: { email: normalizedEmail },
    })

    if (!pendingReg) {
      return NextResponse.json({ error: 'Invalid or expired OTP' }, { status: 400 })
    }

    if (pendingReg.otpExpiresAt < new Date()) {
      await getPrisma().pendingRegistration.delete({
        where: { id: pendingReg.id },
      })
      return NextResponse.json({ error: 'Invalid or expired OTP' }, { status: 400 })
    }

    const isValidOTP = bcrypt.compareSync(otp, pendingReg.hashedOTP)
    if (!isValidOTP) {
      return NextResponse.json({ error: 'Invalid or expired OTP' }, { status: 400 })
    }

    const existingUser = await getPrisma().user.findUnique({
      where: { email: normalizedEmail },
    })

    if (existingUser) {
      await getPrisma().pendingRegistration.delete({
        where: { id: pendingReg.id },
      })
      return NextResponse.json({ error: 'Email already verified. Please login.' }, { status: 200 })
    }

    try {
      const user = await getPrisma().$transaction(async (tx) => {
        const generatedReferralCode = pendingReg.role === 'CUSTOMER'
          ? `REF-${randomBytes(4).toString('hex').toUpperCase()}`
          : null

        let validInfluencerForAttribution: string | null = null
        const influencerCodeToValidate = resolvedInfluencerCode || pendingReg.influencerCode
        if (typeof influencerCodeToValidate === 'string' && influencerCodeToValidate.trim()) {
          const code = influencerCodeToValidate.trim()
          const inf = await tx.influencer.findUnique({
            where: { referralCode: code },
            select: { active: true },
          })
          validInfluencerForAttribution = inf?.active ? code : null
        }

        const createdUser = await tx.user.create({
          data: {
            email: pendingReg.email,
            password: pendingReg.hashedPassword,
            role: pendingReg.role,
            position: pendingReg.role === 'ADMIN' ? pendingReg.position : null,
            isEmailVerified: true,
            emailVerifiedAt: new Date(),
            referralCode: generatedReferralCode,
            registrationIpAddress: pendingReg.registrationIpAddress,
            influencerAttributionCode: validInfluencerForAttribution,
          },
          select: {
            id: true,
            email: true,
            role: true,
          },
        })

        await tx.profile.create({
          data: {
            userId: createdUser.id,
            phone: pendingReg.phone,
            firstName: pendingReg.name,
          },
        })

        if (typeof resolvedMarketingCode === 'string' && resolvedMarketingCode) {
          const officer = await tx.marketingOfficer.findUnique({
            where: { referralCode: resolvedMarketingCode },
          })
          if (!officer || !officer.active) {
            throw new Error('INVALID_MARKETING_REFERRAL_CODE')
          }
          await tx.vendorReferral.create({
            data: {
              vendorUserId: createdUser.id,
              marketingOfficerId: officer.id,
              codeUsed: resolvedMarketingCode,
              amountOwed: 25.00,
            },
          })
        } else if (typeof pendingReg.marketingCode === 'string' && pendingReg.marketingCode.trim()) {
          const officer = await tx.marketingOfficer.findUnique({
            where: { referralCode: pendingReg.marketingCode.trim() },
          })
          if (!officer || !officer.active) {
            throw new Error('INVALID_MARKETING_REFERRAL_CODE')
          }
          await tx.vendorReferral.create({
            data: {
              vendorUserId: createdUser.id,
              marketingOfficerId: officer.id,
              codeUsed: pendingReg.marketingCode.trim(),
              amountOwed: 25.00,
            },
          })
        }

        const influencerCodeToUse = resolvedInfluencerCode || pendingReg.influencerCode
        if (typeof influencerCodeToUse === 'string' && influencerCodeToUse.trim() && pendingReg.registrationIpAddress) {
          const influencer = await tx.influencer.findUnique({
            where: { referralCode: influencerCodeToUse.trim() },
          })
          if (influencer?.active) {
            const existingInfluencerReferral = await tx.influencerReferral.findFirst({
              where: {
                influencerId: influencer.id,
                registrationIpAddress: pendingReg.registrationIpAddress,
                refereeRole: pendingReg.role,
              },
            })
            if (!existingInfluencerReferral) {
              await tx.influencerReferral.create({
                data: {
                  influencerId: influencer.id,
                  refereeId: createdUser.id,
                  refereeRole: pendingReg.role,
                  codeUsed: influencerCodeToUse.trim(),
                  registrationIpAddress: pendingReg.registrationIpAddress,
                },
              })
            }
          }
        }

        return {
          id: createdUser.id,
          email: createdUser.email,
          role: createdUser.role,
        }
      })

      const resolvedInfluencerCodeForPerks = typeof resolvedInfluencerCode === 'string' && resolvedInfluencerCode
        ? resolvedInfluencerCode
        : typeof pendingReg.influencerCode === 'string' && pendingReg.influencerCode.trim()
          ? pendingReg.influencerCode.trim()
          : null

      if (pendingReg.role === 'VENDOR') {
        if (resolvedInfluencerCodeForPerks) {
          try {
            await createInfluencerVendorTrial(user.id, resolvedInfluencerCodeForPerks)
          } catch (trialErr) {
            console.error('Failed to create influencer vendor trial:', trialErr)
            try {
              await ensureFreeSubscription(user.id)
            } catch (fallbackErr) {
              console.error('Failed to create fallback free subscription:', fallbackErr)
            }
          }
        } else {
          try {
            await ensureFreeSubscription(user.id)
          } catch (subscriptionErr) {
            console.error('Failed to create free subscription for new vendor:', subscriptionErr)
          }
        }
      }

      try {
        await creditInfluencerSignupBonus(user.id, resolvedInfluencerCodeForPerks ?? '')
      } catch (bonusErr) {
        console.error('Influencer signup bonus failed:', bonusErr)
      }

      await getPrisma().pendingRegistration.delete({
        where: { id: pendingReg.id },
      })

      try {
        await processReferralSignup({
          referralCode: pendingReg.referralCode,
          userId: user.id,
          registrationIpAddress: pendingReg.registrationIpAddress,
          role: pendingReg.role,
        })
      } catch (referralErr) {
        console.error('Referral processing failed:', {
          error: referralErr,
          referrerCode: pendingReg.referralCode,
          newUserId: user.id,
          timestamp: new Date().toISOString(),
        })
      }

      const sessionId = randomBytes(32).toString('hex')

      await getPrisma().session.create({
        data: {
          sessionId,
          userId: user.id,
          isExpired: false,
        },
      })

      const token = generateToken({ userId: user.id, role: user.role, sessionId })

      let isOnboarded: boolean | undefined = undefined
      if (user.role === 'VENDOR') {
        isOnboarded = await isVendorOnboarded(user.id)
      }

      let influencerPerk: { signupPoints: number; vendorTrial: boolean; influencerName: string } | undefined
      if (resolvedInfluencerCodeForPerks) {
        const perks = await getInfluencerPerksConfig(resolvedInfluencerCodeForPerks)
        if (perks) {
          const influencer = await getPrisma().influencer.findUnique({
            where: { referralCode: resolvedInfluencerCodeForPerks },
            select: { name: true },
          })
          influencerPerk = {
            signupPoints: perks.customerSignupPoints,
            vendorTrial: pendingReg.role === 'VENDOR',
            influencerName: influencer?.name ?? resolvedInfluencerCodeForPerks,
          }
        }
      }

      const response = NextResponse.json({
        message: 'Email verified successfully',
        email: user.email,
        isEmailVerified: true,
        user: { id: user.id, email: user.email, role: user.role },
        isOnboarded,
        token,
        influencerPerk,
      }, { status: 200 })

      response.cookies.set('token', token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 60 * 60 * 24 * 7,
        path: '/',
      })

      return response
    } catch (error: any) {
      if (error.message === 'INVALID_MARKETING_REFERRAL_CODE') {
        return NextResponse.json({ error: 'Invalid marketing referral code' }, { status: 400 })
      }
      if (error.code === 'P2002') {
        if (error.meta?.target?.includes('email')) {
          await getPrisma().pendingRegistration.delete({
            where: { id: pendingReg.id },
          })
          return NextResponse.json({ error: 'Email already verified. Please login.' }, { status: 200 })
        }
        if (error.meta?.target?.includes('slug')) {
          return NextResponse.json({ error: 'Store slug conflict. Please contact support.' }, { status: 500 })
        }
      }
      console.error('Email verification error:', error)
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  } catch (error) {
    console.error('Email verification error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
