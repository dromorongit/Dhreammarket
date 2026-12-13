import { SITE_URL } from '@/lib/site-config'

function appOrigin(): string {
  return new URL(SITE_URL).origin
}

function wwwCounterpart(origin: string): string {
  const url = new URL(origin)
  const host = url.hostname
  if (host.startsWith('www.')) {
    url.hostname = host.slice(4)
  } else {
    url.hostname = 'www.' + host
  }
  return url.origin
}

// Allowed origins for state-changing auth routes: the origin of getAppUrl()
// (SITE_URL), its www/non-www counterpart, and http://localhost:3000 when not
// in production.
export function allowedOrigins(): string[] {
  const origins = new Set<string>()
  origins.add(appOrigin())
  origins.add(wwwCounterpart(appOrigin()))
  if (process.env.NODE_ENV !== 'production') {
    origins.add('http://localhost:3000')
  }
  return [...origins]
}

// Returns true when the request is a cross-site browser request that should be
// rejected (CSRF guard). Never throws.
// - Origin present and not in the allowed set -> reject.
// - Sec-Fetch-Site: cross-site -> reject.
// - Both headers absent (non-browser clients) -> allow.
// - Origin matches -> allow.
export function isCrossSiteRequest(request: Request): boolean {
  const origin = request.headers.get('origin')
  const secFetchSite = request.headers.get('sec-fetch-site')

  if (origin !== null) {
    let parsed: string
    try {
      parsed = new URL(origin).origin
    } catch {
      return true
    }
    if (!allowedOrigins().includes(parsed)) {
      return true
    }
  }

  if (secFetchSite === 'cross-site') {
    return true
  }

  return false
}
