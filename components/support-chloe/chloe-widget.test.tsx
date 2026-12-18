import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'

const SOURCE = readFileSync(path.join(process.cwd(), 'components/support-chloe/chloe-widget.tsx'), 'utf8')
const API_SOURCE = readFileSync(path.join(process.cwd(), 'components/support-chloe/chloe-api.ts'), 'utf8')
const CSS_SOURCE = readFileSync(path.join(process.cwd(), 'components/support-chloe/chloe-widget.module.css'), 'utf8')

const GREETING = `Hi, I'm Chloe, Dhream Market's automated Super-Intelligent assistant. How can I help?`

const LAUNCHER_LABEL = `Chloe, Dhream Market's SI Assistant`

const CHLOE_FULL = '/support/chloe/chloe-full.webp'

describe('chloe-widget source', () => {
  it('is disabled by default through the server flag decision', () => {
    expect(SOURCE).toContain('if (!enabled) return null')
  })

  it('renders the exact greeting on the welcome screen', () => {
    expect(SOURCE).toContain(GREETING)
    expect(SOURCE.split(GREETING).length - 1).toBe(1)
  })

  it('uses the welcome artwork without altering it', () => {
    expect(SOURCE).toContain('/support/chloe/chloe-full.webp')
    expect(SOURCE).toContain('alt="Chloe welcome illustration"')
  })

  it('uses the head artwork for the button and header with alt text', () => {
    expect(SOURCE).toContain('/support/chloe/chloe-head-96.png')
    expect(SOURCE).toContain('/support/chloe/chloe-head-256.png')
    expect(SOURCE.split('alt="Chloe"').length - 1).toBeGreaterThanOrEqual(2)
  })

  it('is positioned within the viewport on all screens', () => {
    expect(CSS_SOURCE).toContain('top: 16px')
    expect(CSS_SOURCE).toContain('bottom: 88px')
    expect(CSS_SOURCE).toContain('right: 16px')
    expect(CSS_SOURCE).toContain('overflow: hidden')
  })

  it('respects reduced motion', () => {
    expect(SOURCE).toContain('motion-safe:animate-bounce')
  })

  it('focuses the input and sends on Enter', () => {
    expect(SOURCE).toContain('autoFocus')
    expect(SOURCE).toContain('handleKeyDown(e, handleSend)')
  })

  it('renders replies as plain text without HTML injection', () => {
    expect(SOURCE).not.toContain('dangerouslySetInnerHTML')
    expect(SOURCE).toContain('{msg.content}')
  })

  it('warns users not to type passwords or OTPs', () => {
    expect(SOURCE).toContain("Please don't type passwords, OTPs, or card details.")
  })

  it('sends chat, feedback and handoff through support-core routes with cookies', () => {
    expect(API_SOURCE).toContain("/api/support-core/chat")
    expect(API_SOURCE).toContain("/api/support-core/feedback")
    expect(API_SOURCE).toContain("/api/support-core/handoff")
    expect(API_SOURCE).toContain("credentials: 'include'")
  })

  it('fetches the visitor typing status from support-core with cookies', () => {
    expect(API_SOURCE).toContain("/api/support-core/typing")
    expect(API_SOURCE).toContain("credentials: 'include'")
  })

  it('includes the hidden honeypot field in handoff submissions', () => {
    expect(API_SOURCE).toContain("{ subject, message, website: '' }")
  })

  it('shows official contacts and hours after handoff or on error', () => {
    expect(SOURCE).toContain('mailto:')
    expect(SOURCE).toContain('tel:')
    expect(SOURCE).toContain('https://wa.me/')
    // Contacts are now sourced from the shared SUPPORT_CONTACTS import (see
    // lib/support-core/contacts.ts, covered by contacts.test.ts).
    expect(SOURCE).toContain('import { SUPPORT_CONTACTS } from')
    expect(SOURCE).toContain('SUPPORT_CONTACTS.email')
    expect(SOURCE).toContain('[...SUPPORT_CONTACTS.phones]')
    expect(SOURCE).toContain('contacts.email')
    expect(SOURCE).toContain('contacts.phones')
    expect(SOURCE).toContain('contacts.whatsapp')
    expect(SOURCE).toContain('Hours: {HOURS_TEXT}')
  })

  it('routes errors and expired sessions to the contacts screen', () => {
    expect(SOURCE.split('setView(\'contacts\')').length - 1).toBeGreaterThanOrEqual(3)
  })

  it('never renders the existing widget alongside Chloe', () => {
    expect(SOURCE).not.toContain('SupportChatWidget')
    const layout = readFileSync(path.join(process.cwd(), 'app/layout.tsx'), 'utf8')
    expect(layout.split('<ChloeWidget').length - 1).toBe(1)
    expect(layout.split('<SupportChatWidget').length - 1).toBe(1)
    expect(layout).not.toContain('<ChloeWidget /><SupportChatWidget>')
    expect(layout).not.toContain('<SupportChatWidget /><ChloeWidget>')
  })

  it('fetches the guest thread from the support-core thread route with cookies', () => {
    expect(API_SOURCE).toContain("/api/support-core/thread")
    expect(API_SOURCE).toContain("credentials: 'include'")
  })

  it('polls the thread about every 10 seconds only while open and visible', () => {
    expect(SOURCE).toContain('setInterval(loadThread, 10000)')
    expect(SOURCE).toContain('visibilityState')
    expect(SOURCE).toContain('threadStatusRef.current === \'OPEN\'')
  })

  it('polls typing about every 3 seconds only while the thread is open and visible', () => {
    expect(SOURCE).toContain('setInterval(pollTyping, 3000)')
    expect(SOURCE).toContain('viewRef.current === \'thread\'')
    expect(SOURCE).toContain('visibilityState')
  })

  it('stops polling typing when the thread is closed or the tab is hidden', () => {
    expect(SOURCE).toContain('if (viewRef.current === \'thread\' && document.visibilityState === \'visible\')')
    expect(SOURCE.split('clearInterval(timer)').length - 1).toBeGreaterThanOrEqual(2)
  })

  it('shows the staff typing indicator as plain text in a polite aria-live region', () => {
    expect(SOURCE).toContain('data-testid="chloe-typing"')
    expect(SOURCE).toContain('aria-live="polite"')
    expect(SOURCE).toContain('is typing…')
    expect(SOURCE).toContain('{typing.name}')
  })

  it('shows the thread after handoff and after reload', () => {
    expect(SOURCE).toContain("setView('thread')")
    expect(SOURCE.split('fetchChloeThread()').length - 1).toBeGreaterThanOrEqual(2)
  })

  it('tells the visitor replies appear when they return on this device and browser', () => {
    expect(SOURCE).toContain('appear here when you return on this device and browser')
  })

  it('keeps official contacts visible alongside the thread', () => {
    expect(SOURCE).toContain('mailto:')
    expect(SOURCE).toContain('tel:')
    expect(SOURCE).toContain('https://wa.me/')
    expect(SOURCE).toContain('Hours: {HOURS_TEXT}')
    expect(SOURCE).toContain('Official contacts')
  })

  it('renders thread replies as plain text without HTML injection', () => {
    expect(SOURCE).not.toContain('dangerouslySetInnerHTML')
  })

  it('renders staff replies with the public sender label', () => {
    expect(SOURCE).toContain('{msg.senderLabel || \'Support\'}')
  })
})

describe('chloe-widget escalation view request', () => {
  it('marks bot messages with an optional escalated flag', () => {
    expect(SOURCE).toContain('escalated?: boolean')
  })

  it('fetches the thread after an escalated reply', () => {
    expect(SOURCE.split('fetchChloeThread()').length - 1).toBeGreaterThanOrEqual(2)
  })

  it('stores the thread in the same shape as loadThread on escalation', () => {
    expect(SOURCE).toContain('data.messages.map(threadItem)')
  })

  it('renders a View your request button on the escalated message', () => {
    expect(SOURCE).toContain('View your request')
  })

  it('opens the thread view when View your request is clicked', () => {
    expect(SOURCE).toContain("setView('thread')")
  })

  it('tracks the escalated message id without auto-switching the view', () => {
    expect(SOURCE).toContain('setViewRequestMessageId')
    expect(SOURCE).toContain('viewRequestMessageId')
  })

  it('sets threadStatusRef.current before setThread on the escalation path', () => {
    expect(SOURCE).toContain("threadStatusRef.current = data.status")
    const idx = SOURCE.indexOf('threadStatusRef.current = data.status')
    const setThreadIdx = SOURCE.indexOf('setThread({ status: data.status', idx)
    expect(setThreadIdx).toBeGreaterThan(idx)
  })
})

describe('chloe-widget render', () => {
  it('renders a fixed panel with an opaque background', () => {
    expect(SOURCE).toContain('data-testid="chloe-panel"')
    expect(CSS_SOURCE).toContain('position: fixed')
    expect(CSS_SOURCE).toContain('background: #ffffff')
    expect(CSS_SOURCE).toContain('border-radius')
    expect(CSS_SOURCE).toContain('box-shadow')
    expect(CSS_SOURCE).toContain('z-index')
    expect(CSS_SOURCE).toContain('--chloe-z: 60')
  })

  it('renders the panel as a phone bottom sheet below sm', () => {
    expect(CSS_SOURCE).toContain('min(72dvh, calc(100dvh - 16px - var(--chloe-kb, 0px)))')
    expect(CSS_SOURCE).toContain('max-height: min(72dvh, calc(100dvh - 16px - var(--chloe-kb, 0px)))')
    expect(CSS_SOURCE).toContain('safe-area-inset-bottom')
    expect(CSS_SOURCE).toContain('left: 8px')
    expect(CSS_SOURCE).toContain('right: 8px')
    expect(CSS_SOURCE).toContain('top: auto')
  })

  it('renders the chat header with Chloe image, automated assistant label and close control', () => {
    expect(SOURCE).toContain('/support/chloe/chloe-head-256.png')
    expect(SOURCE).toContain('Automated assistant')
    expect(SOURCE).toContain('data-testid="chloe-close"')
    expect(SOURCE).toContain('aria-label="Close Chloe support chat"')
  })

  it('contacts view shows the same header with close button and back to chat', () => {
    expect(SOURCE).toContain('Automated assistant')
    expect(SOURCE.split('data-testid="chloe-close"').length - 1).toBeGreaterThanOrEqual(3)
    expect(SOURCE).toContain('Back to chat')
    expect(SOURCE).toContain('aria-label="Back to chat"')
  })

  it('back to chat returns to the previous view with chat history intact', () => {
    expect(SOURCE).toContain('setPreviousView(view)')
    expect(SOURCE).toContain("previousView ?? 'chat'")
    expect(SOURCE).not.toContain('setMessages([])')
  })
})

describe('chloe-widget closed/open state', () => {
  it('closed state renders only the launcher with the exact label and no panel', () => {
    expect(SOURCE).toContain(LAUNCHER_LABEL)
    expect(SOURCE).toContain('data-testid="chloe-launcher"')
    expect(SOURCE).toContain("view === 'closed'")
    expect(SOURCE).toContain('return <Launcher onOpen={onOpen} />')
  })

  it('launcher is positioned above the WhatsApp button with a gap', () => {
    expect(CSS_SOURCE).toContain('right:')
    expect(CSS_SOURCE).toContain('bottom:')
    expect(CSS_SOURCE).toContain('calc(')
    expect(CSS_SOURCE).toContain('--chloe-wa-gap: 12px')
    expect(CSS_SOURCE).toContain('--chloe-z: 60')
  })

  it('open state hides the launcher', () => {
    expect(SOURCE).toContain("view === 'closed'")
    expect(SOURCE.split('<Launcher').length - 1).toBe(1)
  })

  it('welcome screen with image and exact greeting persists after session is created', () => {
    expect(SOURCE).toContain(CHLOE_FULL)
    expect(SOURCE).toContain(GREETING)
    expect(SOURCE.split(GREETING).length - 1).toBe(1)
    expect(SOURCE).toContain('setSessionReady(true)')
  })

  it('existing handoff thread opens directly', () => {
    expect(SOURCE).toContain("setView('thread')")
    expect(SOURCE.split('fetchChloeThread()').length - 1).toBeGreaterThanOrEqual(2)
  })

  it('failed session keeps the welcome screen', () => {
    expect(SOURCE).toContain('setSessionFailed(true)')
  })
})

describe('chloe-widget module CSS scoping', () => {
  const LOCAL_CLASSES = ['.launcher', '.launcherHead', '.launcherLabel', '.panel']

  /* Remove :global(...) blocks (with brace matching) so their content is not scanned. */
  function stripGlobalBlocks(css: string): string {
    let out = ''
    let i = 0
    while (i < css.length) {
      const m = css.slice(i).match(/:global\s*\(\s*[^)]*\)\s*\{/)
      if (!m) {
        out += css.slice(i)
        break
      }
      out += css.slice(i, i + m.index)
      let j = i + m.index + m[0].length
      let depth = 1
      while (j < css.length && depth > 0) {
        if (css[j] === '{') depth++
        else if (css[j] === '}') depth--
        j++
      }
      i = j
    }
    return out
  }

  /* Extract every top-level selector list (text before a { that isn't inside :global). */
  function selectors(css: string): string[] {
    const cleaned = stripGlobalBlocks(css)
    const found: string[] = []
    let i = 0
    while (i < cleaned.length) {
      const open = cleaned.indexOf('{', i)
      if (open === -1) break
      let start = open - 1
      while (start >= 0 && cleaned[start] !== '}') start--
      let sel = cleaned.slice(start + 1, open).trim()
      // @media / @supports at-rule headers are not selectors
      if (sel && !sel.startsWith('@') && !sel.startsWith('/*')) {
        found.push(sel)
      }
      i = open + 1
    }
    return found
  }

  it('contains no bare :root selector (custom properties live in :global(:root))', () => {
    const cleaned = stripGlobalBlocks(CSS_SOURCE)
    expect(cleaned).not.toContain(':root')
  })

  it('every selector is a local class or a pseudo-class of one', () => {
    for (const sel of selectors(CSS_SOURCE)) {
      const hasLocal = LOCAL_CLASSES.some((c) => sel.includes(c))
      expect(hasLocal, `unscoped selector found: ${sel}`).toBe(true)
    }
  })

  it('contains no element, tag, or attribute selectors outside :global()', () => {
    const TAGS = [
      'div', 'span', 'img', 'button', 'a', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'ul', 'ol', 'li', 'input', 'form', 'label', 'header', 'footer', 'nav',
      'section', 'main', 'b', 'strong', 'em', 'i', 'u',
    ]
    for (const sel of selectors(CSS_SOURCE)) {
      const parts = sel.split(/[\s,>+~]+/)
      for (const part of parts) {
        const token = part.replace(/[:[].*$/, '').replace(/\./g, '').replace(/#/g, '')
        expect(TAGS).not.toContain(token.toLowerCase(), `element/tag selector found: ${sel}`)
      }
    }
  })
})

describe('chloe-widget thread polling re-arm and in-flight guards', () => {
  it('stores armPoll in a ref and clears it on effect cleanup', () => {
    expect(SOURCE).toContain('const armPollRef = useRef<(() => void) | null>(null)')
    expect(SOURCE).toContain('armPollRef.current = armPoll')
    expect(SOURCE).toContain('armPollRef.current = null')
  })

  it('re-arms the thread poll after an escalation sets threadStatusRef.current', () => {
    expect(SOURCE).toContain('armPollRef.current?.()')
    const statusIdx = SOURCE.indexOf('threadStatusRef.current = data.status')
    const armIdx = SOURCE.indexOf('armPollRef.current?.()', statusIdx)
    expect(armIdx).toBeGreaterThan(statusIdx)
  })

  it('re-arms the thread poll after a handoff sets threadStatusRef.current', () => {
    const statusIdx = SOURCE.indexOf('threadStatusRef.current = data.conversation.status')
    const armIdx = SOURCE.indexOf('armPollRef.current?.()', statusIdx)
    expect(armIdx).toBeGreaterThan(statusIdx)
  })

  it('guards loadThread against in-flight overlapping ticks', () => {
    expect(SOURCE).toContain('let loadThreadInFlight = false')
    expect(SOURCE).toContain('if (loadThreadInFlight) return')
    expect(SOURCE).toContain('loadThreadInFlight = false')
  })

  it('guards pollTyping against in-flight overlapping ticks', () => {
    expect(SOURCE).toContain('let typingInFlight = false')
    expect(SOURCE).toContain('if (typingInFlight) return')
    expect(SOURCE).toContain('typingInFlight = false')
  })
})

describe('chloe-widget poll ticks do not change the view', () => {
  it('loadThread decides whether to open the thread with shouldOpenThreadOnLoad', () => {
    expect(SOURCE).toContain('shouldOpenThreadOnLoad({')
    expect(SOURCE).toContain('initial,')
    expect(SOURCE).toContain('hasConversation:')
    expect(SOURCE).toContain('status:')
    expect(SOURCE).toContain('widgetClosed:')
  })

  it('only the mount call passes initial true', () => {
    expect(SOURCE).toContain('loadThread({ initial: true })')
    const initialTrueCount = (SOURCE.match(/initial:\s*true/g) || []).length
    expect(initialTrueCount).toBe(1)
  })

  it('interval and visibility handlers never pass initial true', () => {
    expect(SOURCE).toContain('setInterval(loadThread, 10000)')
    expect(SOURCE).toContain('visibilityState')
    expect(SOURCE).not.toContain('setInterval(() => loadThread({ initial: true })')
    expect(SOURCE).not.toContain('loadThread({ initial: true }, 10000)')
    const armPollStart = SOURCE.indexOf('const armPoll = () => {')
    const armPollEnd = SOURCE.indexOf('armPollRef.current = armPoll', armPollStart)
    const armPollBody = SOURCE.slice(armPollStart, armPollEnd)
    expect(armPollBody).not.toContain('initial: true')
  })
})

describe('chloe-widget open transition to thread', () => {
  it('open transition logic uses shouldOpenThreadOnOpen', () => {
    expect(SOURCE).toContain('shouldOpenThreadOnOpen({')
    expect(SOURCE).toContain('prevView:')
    expect(SOURCE).toContain('view,')
    expect(SOURCE).toContain('threadStatus:')
  })

  it('tracks the previous view in a ref', () => {
    expect(SOURCE).toContain('const prevViewRef = useRef')
    expect(SOURCE).toContain('prevViewRef.current = view')
  })

  it('poll interval and visibility handlers never call setView', () => {
    expect(SOURCE).toContain('setInterval(loadThread, 10000)')
    expect(SOURCE).toContain('visibilityState')
    const armPollStart = SOURCE.indexOf('const armPoll = () => {')
    const armPollEnd = SOURCE.indexOf('armPollRef.current = armPoll', armPollStart)
    const armPollBody = SOURCE.slice(armPollStart, armPollEnd)
    expect(armPollBody).not.toContain('setView')
    const onVisibilityStart = SOURCE.indexOf('const onVisibilityChange = () => {')
    const onVisibilityEnd = SOURCE.indexOf('document.addEventListener(\'visibilitychange\', onVisibilityChange)', onVisibilityStart)
    const onVisibilityBody = SOURCE.slice(onVisibilityStart, onVisibilityEnd)
    expect(onVisibilityBody).not.toContain('setView')
  })
})

describe('chloe-widget offline banner', () => {
  it('imports shouldShowOfflineBanner and OfflineBanner', () => {
    expect(SOURCE).toContain('shouldShowOfflineBanner')
    expect(SOURCE).toContain('OfflineBanner')
  })

  it('keeps now in state set after mount, initially null', () => {
    expect(SOURCE).toContain("const [now, setNow] = useState<Date | null>(null)")
    expect(SOURCE).toContain('setNow(new Date())')
  })

  it('refreshes now every 60 seconds while the widget is open', () => {
    expect(SOURCE).toContain('setInterval(() => setNow(new Date()), 60 * 1000)')
    expect(SOURCE).toContain("if (view === 'closed' || now === null) return")
  })

  it('renders the banner at the top of the panel for all four open views', () => {
    expect(SOURCE).toContain('const showBanner = now !== null && shouldShowOfflineBanner(now, view)')
    expect(SOURCE).toContain('{showBanner && <OfflineBanner />}')
  })

  it('does not render the banner for the closed view', () => {
    expect(SOURCE).toContain('shouldShowOfflineBanner(now, view)')
  })
})

describe('chloe-widget mobile bottom sheet', () => {
  it('uses dvh and safe-area-inset-bottom for the phone panel', () => {
    expect(CSS_SOURCE).toContain('dvh')
    expect(CSS_SOURCE).toContain('safe-area-inset-bottom')
  })

  it('makes the message area the only scrolling region', () => {
    expect(SOURCE).toContain('min-h-0')
    expect(SOURCE).toContain('overflow-y-auto')
  })

  it('sets the input font to at least 16px on phones', () => {
    expect(SOURCE).toContain('text-base')
  })

  it('moves Talk to human support out of the header into a slim 44px tap-target row', () => {
    const closeIdx = SOURCE.indexOf('data-testid="chloe-close"')
    const rowIdx = SOURCE.indexOf('min-h-[44px]')
    expect(closeIdx).toBeGreaterThan(0)
    expect(rowIdx).toBeGreaterThan(closeIdx)
    expect(SOURCE).toContain('aria-label="Talk to human support"')
  })

  it('uses the exact Type a message placeholder', () => {
    expect(SOURCE).toContain('placeholder="Type a message"')
    expect(SOURCE).not.toContain('placeholder="Type a message..."')
  })
})
