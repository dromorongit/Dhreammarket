import { cookies } from 'next/headers'
import type { Metadata, Viewport } from 'next'
import './globals.css'
import { Navbar } from '@/components/Navbar'
import TopContactBar from '@/components/TopContactBar'
import { Footer } from '@/components/Footer'
import { CartProvider } from '@/lib/CartContext'
import QueryProvider from '@/components/QueryProvider'
import { CookieConsentBanner } from '@/components/CookieConsentBanner'
import { OrganizationJsonLd } from '@/components/seo/OrganizationJsonLd'
import GoogleAnalytics from '@/components/GoogleAnalytics'
import { getServerSession } from '@/lib/auth'
import { supportCoreMode, SUPPORT_CORE_PREVIEW_COOKIE, verifySupportCorePreviewCookie } from '@/lib/support-core/proxy'
import { isReturnsFlowEnabled } from '@/lib/feature-flags'
import WaitlistPromo from '@/components/WaitlistPromo'
import { SupportChatWidget } from '@/components/support-ai/support-chat-widget'
import { ChloeWidget } from '@/components/support-chloe/chloe-widget'
import { shouldShowChloe } from '@/components/support-chloe/chloe-decisions'
import { Suspense } from 'react'

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
}

export const metadata: Metadata = {
  title: {
    default: 'Dhream Market — The Trusted Home of Ghanaian Trade Online',
    template: '%s | Dhream Market',
  },
  description: 'Shop from verified Ghanaian vendors and pay securely with Paystack. Dhream Market makes online buying and selling in Ghana safe, simple, and fair.',
  openGraph: {
    siteName: 'Dhream Market',
    locale: 'en_GH',
    type: 'website',
    title: 'Dhream Market — The Trusted Home of Ghanaian Trade Online',
    description: 'Shop from verified Ghanaian vendors and pay securely with Paystack. Dhream Market makes online buying and selling in Ghana safe, simple, and fair.',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Dhream Market — The Trusted Home of Ghanaian Trade Online',
    description: 'Shop from verified Ghanaian vendors and pay securely with Paystack. Dhream Market makes online buying and selling in Ghana safe, simple, and fair.',
  },
  icons: {
    icon: [{ url: '/assets/images/dhreammarket.png', type: 'image/png', sizes: '512x512' }],
    apple: '/assets/images/dhreammarket.png',
  },
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const session = await getServerSession()
  const returnsFlowEnabled = isReturnsFlowEnabled()
  const mode = supportCoreMode()
  const previewToken = cookies().get(SUPPORT_CORE_PREVIEW_COOKIE)?.value ?? null
  const supportCoreAccessible =
    mode === 'on' || (mode === 'preview' && previewToken !== null && (await verifySupportCorePreviewCookie(previewToken)))
  const showChloe = shouldShowChloe(supportCoreAccessible, session !== null)

  return (
    <html lang="en">
      <body className="font-sans overflow-x-hidden">
        <Suspense fallback={null}>
          <GoogleAnalytics />
        </Suspense>
        <OrganizationJsonLd />
        <CartProvider>
          <QueryProvider>
            <TopContactBar />
            <Navbar returnsFlowEnabled={returnsFlowEnabled} />
            <main className="min-h-screen">
              {children}
            </main>
             <Footer />
               <CookieConsentBanner />
                 {showChloe ? <ChloeWidget enabled={showChloe} /> : <SupportChatWidget userRole={session?.role ?? null} />}
                <WaitlistPromo />

           </QueryProvider>
        </CartProvider>
      </body>
    </html>
  )
}