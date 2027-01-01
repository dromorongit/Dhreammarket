'use client'

import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/Button'
import { MdArrowForward } from 'react-icons/md'

export function RegistrationCTA() {
  const { data: user, isPending } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: async () => {
      const response = await fetch('/api/auth/me')
      if (!response.ok) return null
      const data = await response.json()
      return data.user ?? null
    },
    retry: false,
  })

  const loggedIn = !isPending && !!user

  if (isPending) {
    return (
      <section className="relative bg-transparent">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col items-start gap-3">
            <div className="h-8 w-72 rounded bg-slate-100 animate-pulse" />
            <div className="h-8 w-40 rounded-full bg-slate-100 animate-pulse" />
          </div>
        </div>
      </section>
    )
  }

  if (loggedIn) {
    return (
      <section className="relative bg-transparent">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col items-start gap-3">
            <h2 className="text-xl sm:text-2xl lg:text-3xl font-bold text-deep-navy leading-tight">
              Enjoy a seamless experience
            </h2>
            <Link href="/marketplace">
              <Button variant="primary" className="rounded-full px-3 py-1 text-xs font-medium shadow-sm hover:shadow-md transition-all">
                Go to Marketplace
                <MdArrowForward className="w-3 h-3 ml-1" />
              </Button>
            </Link>
          </div>
        </div>
      </section>
    )
  }

  return (
    <section className="relative bg-transparent">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col items-start gap-3">
          <h2 className="text-xl sm:text-2xl lg:text-3xl font-bold text-deep-navy leading-tight">
            Want a better shopping experience?
          </h2>
          <Link href="/register">
            <Button variant="primary" className="rounded-full px-3 py-1 text-xs font-medium shadow-sm hover:shadow-md transition-all">
              Create Free Account
              <MdArrowForward className="w-3 h-3 ml-1" />
            </Button>
          </Link>
        </div>
      </div>
    </section>
  )
}