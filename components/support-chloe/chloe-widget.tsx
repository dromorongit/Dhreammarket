'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/Button'
import {
  createChloeSession,
  fetchChloeThread,
  loadEscalationThread,
  requestChloeHandoff,
  sendChloeFeedback,
  sendChloeMessage,
  sendChloeThreadReply,
  fetchChloeTyping,
  type ChloeContacts,
  type ThreadMessage,
  type TypingStatus,
} from '@/components/support-chloe/chloe-api'
import { handleKeyDown, shouldOpenThreadOnLoad, shouldOpenThreadOnOpen, shouldShowOfflineBanner, computeKeyboardOffset } from '@/components/support-chloe/chloe-decisions'
import { SUPPORT_CONTACTS } from '@/lib/support-core/contacts'
import { OfflineBanner } from './offline-banner'
import styles from './chloe-widget.module.css'

const CHLOE_HEAD_96 = '/support/chloe/chloe-head-96.png'
const CHLOE_HEAD_256 = '/support/chloe/chloe-head-256.png'
const CHLOE_FULL = '/support/chloe/chloe-full.webp'

const GREETING = `Hi, I'm Chloe, Dhream Market's automated Super-Intelligent assistant. How can I help?`

const LAUNCHER_LABEL = `Chloe, Dhream Market's SI Assistant`

const PRIVACY_NOTICE = `Heads up: Chloe is automated. Please don't type passwords, OTPs, or card details.`

const HOURS_TEXT = 'Mon-Fri 9-6 GMT'

const DEFAULT_CONTACTS: ChloeContacts = {
  email: SUPPORT_CONTACTS.email,
  phones: [...SUPPORT_CONTACTS.phones],
  whatsapp: SUPPORT_CONTACTS.whatsapp,
}

const RETURN_NOTICE = `Replies from our support team appear here when you return on this device and browser.`

type View = 'closed' | 'welcome' | 'chat' | 'thread' | 'contacts'

interface ChloeMessage {
  id: string
  role: 'user' | 'bot'
  content: string
  timestamp: Date
  escalated?: boolean
}

interface ThreadItem {
  id: string
  sender: 'visitor' | 'support'
  content: string
  timestamp: Date
  senderLabel?: string
}

function formatTime(date: Date): string {
  return new Date(date).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

function threadItem(msg: ThreadMessage): ThreadItem {
  return {
    id: `${msg.sender}_${msg.time}`,
    sender: msg.sender,
    content: msg.text,
    timestamp: new Date(msg.time),
    senderLabel: msg.senderLabel,
  }
}

export function WelcomeView({ connecting, onStart }: { connecting: boolean; onStart: () => void }) {
  return (
    <div className="flex-1 min-h-0 flex flex-col items-center justify-center p-6 text-center border border-slate-200 rounded-3xl shadow-xl bg-white">
      <img
        src={CHLOE_FULL}
        alt="Chloe welcome illustration"
        className="w-40 h-40 md:w-48 md:h-48 rounded-full object-cover mb-4 border-4 border-gold"
      />
      <h3 className="font-semibold text-deep-navy text-sm md:text-base leading-relaxed">{GREETING}</h3>
      {connecting ? (
        <p className="mt-2 text-xs text-slate-500">Connecting to Chloe...</p>
      ) : (
        <Button onClick={onStart}>Start chatting</Button>
      )}
    </div>
  )
}

export function ChatView({
  messages,
  input,
  sending,
  error,
  onSend,
  onChange,
  onKeyDown,
  onHandoff,
  onFeedback,
  feedbackSending,
  onClose,
  onViewThread,
  viewRequestMessageId,
}: {
  messages: ChloeMessage[]
  input: string
  sending: boolean
  error: string
  onSend: (e: React.FormEvent) => void
  onChange: (value: string) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void
  onHandoff: () => void
  onFeedback: (messageId: string, helpful: boolean) => void
  feedbackSending: Set<string>
  onClose: () => void
      onViewThread: () => void
      viewRequestMessageId: string | null
    }) {
      const messageListRef = useRef<HTMLDivElement>(null)
      const [atMessageBottom, setAtMessageBottom] = useState(true)

      useEffect(() => {
        if (atMessageBottom) {
          const list = messageListRef.current
          if (list) list.scrollTop = list.scrollHeight
        }
      }, [messages, atMessageBottom])

      const handleMessageScroll = useCallback(() => {
        const list = messageListRef.current
        if (!list) return
        setAtMessageBottom(list.scrollHeight - list.scrollTop <= list.clientHeight + 8)
      }, [])

      return (
        <div className="flex flex-col flex-1 min-h-0">
          <div className="bg-gradient-to-r from-deep-navy to-royal-blue text-white p-3 rounded-t-3xl flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <img src={CHLOE_HEAD_256} alt="Chloe" className="w-8 h-8 rounded-full object-cover" />
          <div>
            <div className="font-semibold text-xs">Chloe</div>
            <div className="text-xs text-white/80">Automated assistant</div>
          </div>
        </div>
        <button
          onClick={onClose}
          data-testid="chloe-close"
          aria-label="Close Chloe support chat"
          className="relative z-10 p-1"
        >
          <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div className="bg-slate-50 border-b border-slate-200 shrink-0">
        <button
          onClick={onHandoff}
          aria-label="Talk to human support"
          className="w-full text-left text-xs font-semibold text-blue-700 underline underline-offset-4 hover:text-blue-900 transition-colors min-h-[44px] flex items-center gap-2 px-3 py-2"
        >
          Talk to human support
        </button>
      </div>

      <div
        ref={messageListRef}
        onScroll={handleMessageScroll}
        className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-3 min-h-0"
      >
        {messages.length === 0 && (
          <div className="text-center py-8 text-slate-500 text-sm">
            Send Chloe a message to get started.
          </div>
        )}
        {messages.map((msg) => (
          <div key={msg.id} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'} mb-2`}>
            <div
              className={`max-w-[85%] rounded-2xl px-4 py-2.5 ${
                msg.role === 'user'
                  ? 'bg-royal-blue text-white rounded-br-sm'
                  : 'bg-slate-100 text-deep-navy rounded-bl-sm'
              }`}
            >
              {msg.role === 'bot' && (
                <div className="flex items-center gap-1.5 mb-1">
                  <img src={CHLOE_HEAD_96} alt="Chloe" className="w-4 h-4 rounded-full object-cover" />
                  <span className="text-[10px] font-semibold text-royal-blue">Chloe</span>
                </div>
              )}
              <p className="text-sm whitespace-pre-wrap leading-relaxed">{msg.content}</p>
              {msg.role === 'bot' && (
                <div className="mt-2 flex items-center gap-1">
                  <button
                    onClick={() => onFeedback(msg.id, true)}
                    disabled={feedbackSending.has(msg.id)}
                    className="text-slate-400 hover:text-royal-blue disabled:opacity-50 transition-colors"
                    aria-label="Mark helpful"
                  >
                    &#128077;
                  </button>
                  <button
                    onClick={() => onFeedback(msg.id, false)}
                    disabled={feedbackSending.has(msg.id)}
                    className="text-slate-400 hover:text-rose-500 disabled:opacity-50 transition-colors"
                    aria-label="Mark not helpful"
                  >
                    &#128078;
                  </button>
                  <button
                    onClick={onHandoff}
                    className="text-[10px] font-semibold text-royal-blue underline underline-offset-2 hover:text-deep-navy transition-colors ml-2"
                  >
                    Talk to human support
                  </button>
                  {msg.id === viewRequestMessageId && (
                    <button
                      onClick={onViewThread}
                      className="text-[10px] font-semibold text-royal-blue underline underline-offset-2 hover:text-deep-navy transition-colors ml-2"
                    >
                      View your request
                    </button>
                  )}
                </div>
              )}
              <p className={`text-xs mt-1 ${msg.role === 'user' ? 'text-white/70' : 'text-slate-400'}`}>
                {formatTime(msg.timestamp)}
              </p>
            </div>
          </div>
        ))}
        {sending && (
          <div className="flex justify-start mb-2">
            <div className="bg-slate-100 text-slate-900 rounded-2xl rounded-br-sm px-4 py-2 max-w-[85%]">
              <div className="flex items-center gap-1.5">
                <div className="w-2 h-2 rounded-full bg-slate-400 motion-safe:animate-bounce" style={{ animationDelay: '0ms' }} />
                <div className="w-2 h-2 rounded-full bg-slate-400 motion-safe:animate-bounce" style={{ animationDelay: '150ms' }} />
                <div className="w-2 h-2 rounded-full bg-slate-400 motion-safe:animate-bounce" style={{ animationDelay: '300ms' }} />
              </div>
            </div>
          </div>
        )}
        {error && <p className="text-xs text-rose-600">{error}</p>}
      </div>

      <div className="p-3 border-t border-slate-200 shrink-0">
        <p className="text-[10px] text-slate-500 w-full mb-2 leading-relaxed">{PRIVACY_NOTICE}</p>
        <form onSubmit={onSend} className="flex gap-2 flex-1 min-w-0 shrink-0">
          <input
            autoFocus
            type="text"
            value={input}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={sending}
            placeholder="Type a message"
            className="flex-1 min-w-0 rounded-2xl border border-slate-200 bg-white/80 px-4 py-3 text-base md:text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-royal-blue/50 disabled:bg-slate-50 disabled:cursor-not-allowed"
          />
          <Button type="submit" size="sm" disabled={!input.trim() || sending} className="px-4">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
            </svg>
          </Button>
        </form>
      </div>
    </div>
  )
}

export function ContactsView({
  ticketRef,
  contacts,
  onBack,
  onClose,
}: {
  ticketRef?: string
  contacts: { email: string; phones: string[]; whatsapp: string }
  onBack: () => void
  onClose: () => void
}) {
  const whatsappHref = `https://wa.me/${contacts.whatsapp.replace(/\D/g, '')}`
  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="bg-gradient-to-r from-deep-navy to-royal-blue text-white p-3 rounded-t-3xl flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <img src={CHLOE_HEAD_256} alt="Chloe" className="w-8 h-8 rounded-full object-cover" />
          <div>
            <div className="font-semibold text-xs">Chloe</div>
            <div className="text-xs text-white/80">Automated assistant</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={onBack}
            aria-label="Back to chat"
            className="text-xs font-semibold text-white/90 underline underline-offset-4 hover:text-gold transition-colors"
          >
            Back to chat
          </button>
          <button
            onClick={onClose}
            data-testid="chloe-close"
            aria-label="Close Chloe support chat"
            className="relative z-10 p-1 ml-2"
          >
            <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3 min-h-0 overscroll-contain">
        {ticketRef && (
          <p className="mt-1 text-xs text-slate-500">Your reference: {ticketRef}</p>
        )}
        <p className="mt-3 text-xs text-deep-navy">
          Email:{' '}
          <a href={`mailto:${contacts.email}`} className="text-royal-blue underline underline-offset-2">
            {contacts.email}
          </a>
        </p>
        {contacts.phones.map((phone) => (
          <p key={phone} className="mt-1 text-xs text-deep-navy">
            Phone:{' '}
            <a href={`tel:${phone.replace(/\s/g, '')}`} className="text-royal-blue underline underline-offset-2">
              {phone}
            </a>
          </p>
        ))}
        <p className="mt-1 text-xs text-deep-navy">
          WhatsApp:{' '}
          <a href={whatsappHref} className="text-royal-blue underline underline-offset-2">
            {contacts.whatsapp}
          </a>
        </p>
        <p className="mt-3 text-xs text-deep-navy font-medium">Hours: {HOURS_TEXT}</p>
      </div>
    </div>
  )
}

function ThreadView({
  thread,
  typing,
  replyInput,
  sendingReply,
  error,
  onSendReply,
  onChange,
  onKeyDown,
  onShowContacts,
  onStartNew,
  onClose,
  contacts,
}: {
  thread: { status: string; items: ThreadItem[] }
  typing: TypingStatus
  replyInput: string
  sendingReply: boolean
  error: string
  onSendReply: (e: React.FormEvent) => void
  onChange: (value: string) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void
  onShowContacts: () => void
  onStartNew: () => void
  onClose: () => void
  contacts: ChloeContacts
}) {
  const whatsappHref = `https://wa.me/${contacts.whatsapp.replace(/\D/g, '')}`
  const open = thread.status === 'OPEN'
  const [contactsExpanded, setContactsExpanded] = useState(false)
  const threadListRef = useRef<HTMLDivElement>(null)
  const [atThreadBottom, setAtThreadBottom] = useState(true)

  const typingIndicator = typing.typing && typing.name ? (
    <p
      data-testid="chloe-typing"
      aria-live="polite"
      className="text-center text-[10px] text-slate-500 px-2"
    >
      {typing.name} is typing…
    </p>
  ) : null

      useEffect(() => {
        if (atThreadBottom) {
          const list = threadListRef.current
          if (list) list.scrollTop = list.scrollHeight
        }
      }, [thread.items, atThreadBottom])

      const handleThreadScroll = useCallback(() => {
        const list = threadListRef.current
        if (!list) return
        setAtThreadBottom(list.scrollHeight - list.scrollTop <= list.clientHeight + 8)
      }, [])

      return (
        <div className="flex flex-col flex-1 min-h-0">
          <div className="bg-gradient-to-r from-deep-navy to-royal-blue text-white p-3 rounded-t-3xl flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <img src={CHLOE_HEAD_256} alt="Chloe" className="w-8 h-8 rounded-full object-cover" />
          <div>
            <div className="font-semibold text-xs">Support thread</div>
            <div className={`text-xs text-white/80 capitalize`}>{open ? 'Open' : thread.status}</div>
          </div>
        </div>
        <button
          onClick={onShowContacts}
          className="text-xs font-semibold text-white/90 underline underline-offset-4 hover:text-gold transition-colors"
          aria-label="Show official contacts"
        >
          Official contacts
        </button>
        <button
          onClick={onClose}
          data-testid="chloe-close"
          aria-label="Close Chloe support chat"
          className="relative z-10 p-1 ml-2"
        >
          <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {typingIndicator}

      <div
        ref={threadListRef}
        onScroll={handleThreadScroll}
        className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-3 min-h-0"
      >
        {thread.items.length === 0 && (
          <div className="text-center py-8 text-slate-500 text-sm">
            No messages yet. Send a reply below.
          </div>
        )}
        {thread.items.map((msg) => (
          <div key={msg.id} className={`flex ${msg.sender === 'visitor' ? 'justify-end' : 'justify-start'} mb-2`}>
            <div
              className={`max-w-[85%] rounded-2xl px-4 py-2.5 ${
                msg.sender === 'visitor' ? 'bg-royal-blue text-white rounded-bl-sm' : 'bg-slate-100 text-deep-navy rounded-br-sm'
              }`}
            >
              {msg.sender === 'support' && (
                <div className="flex items-center gap-1.5 mb-1">
                  <span className="text-[10px] font-semibold text-royal-blue">
                    {msg.senderLabel || 'Support'}
                  </span>
                </div>
              )}
              <p className="text-sm whitespace-pre-wrap leading-relaxed">{msg.content}</p>
              <p className={`text-xs mt-1 ${msg.sender === 'visitor' ? 'text-white/70' : 'text-slate-400'}`}>
                {formatTime(msg.timestamp)}
              </p>
            </div>
          </div>
        ))}
        {error && <p className="text-xs text-rose-600">{error}</p>}
      </div>

      <p className="text-[10px] text-slate-500 text-center px-2 shrink-0">
        Hours: {HOURS_TEXT} · {RETURN_NOTICE}
      </p>
      <button
        onClick={() => setContactsExpanded((expanded) => !expanded)}
        aria-expanded={contactsExpanded}
        className="w-full text-[10px] font-semibold text-deep-navy underline underline-offset-4 hover:text-gold transition-colors py-1 shrink-0"
      >
        {contactsExpanded ? 'Hide contacts' : 'Contact us'}
      </button>
      {contactsExpanded && (
        <div className="border-t border-slate-200 bg-white p-2 text-center mt-2">
          <h3 className="font-semibold text-deep-navy text-xs mb-2">Official contacts</h3>
          <p className="text-[10px] text-deep-navy mb-1">
            Email:{' '}
            <a href={`mailto:${contacts.email}`} className="text-royal-blue underline underline-offset-2">
              {contacts.email}
            </a>
          </p>
          {contacts.phones.map((phone) => (
            <p key={phone} className="text-[10px] text-deep-navy mb-1">
              Phone:{' '}
              <a href={`tel:${phone.replace(/\s/g, '')}`} className="text-royal-blue underline underline-offset-2">
                {phone}
              </a>
            </p>
          ))}
          <p className="text-[10px] text-deep-navy mb-2">
            WhatsApp:{' '}
            <a href={whatsappHref} className="text-royal-blue underline underline-offset-2">
              {contacts.whatsapp}
            </a>
          </p>
          <p className="text-[10px] text-deep-navy font-medium">Hours: {HOURS_TEXT}</p>
        </div>
      )}
      {!open && thread.status === 'RESOLVED' && (
        <p className="text-[10px] text-slate-500 text-center px-2 mt-2 shrink-0">
          Replying reopens it so our team can get back to you.
        </p>
      )}
      {thread.status === 'CLOSED' ? (
        <div className="p-2 border-t border-slate-200 flex flex-col gap-2 shrink-0">
          <p className="text-[10px] text-slate-500 text-center px-2">
            This request has been closed. To get help again, start a new request.
          </p>
          <Button onClick={onStartNew} size="sm">
            Start a new request
          </Button>
        </div>
      ) : (
        <div className="p-2 border-t border-slate-200 flex gap-2 shrink-0">
          <form onSubmit={onSendReply} className="flex gap-2 flex-1 min-w-0 shrink-0">
            <input
              autoFocus
              type="text"
              value={replyInput}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={onKeyDown}
              disabled={sendingReply}
              placeholder="Type a reply..."
              className="flex-1 min-w-0 rounded-2xl border border-slate-200 bg-white/80 px-4 py-3 text-base md:text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-royal-blue/50 disabled:bg-slate-50 disabled:cursor-not-allowed"
            />
            <Button type="submit" size="sm" disabled={!replyInput.trim() || sendingReply} className="px-4">
              Send
            </Button>
          </form>
        </div>
      )}
    </div>
  )
}

function Launcher({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      onClick={onOpen}
      data-testid="chloe-launcher"
      aria-label="Open Chloe support chat"
      className={styles.launcher}
    >
      <img src={CHLOE_HEAD_256} alt="Chloe" className={styles.launcherHead} />
      <span className={styles.launcherLabel}>{LAUNCHER_LABEL}</span>
    </button>
  )
}

export function ChloeWidget({ enabled }: { enabled: boolean }) {
  const [view, setView] = useState<View>('closed')
  const [previousView, setPreviousView] = useState<View | null>(null)
  const [sessionReady, setSessionReady] = useState(false)
  const [sessionFailed, setSessionFailed] = useState(false)
  const [messages, setMessages] = useState<ChloeMessage[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [feedbackSending, setFeedbackSending] = useState<Set<string>>(new Set())
  const [handoffResult, setHandoffResult] = useState<{ ok: boolean; ticketRef?: string; contacts?: ChloeContacts } | null>(null)
  const [thread, setThread] = useState<{ status: string; items: ThreadItem[] } | null>(null)
  const [threadLoading, setThreadLoading] = useState(false)
  const [viewRequestMessageId, setViewRequestMessageId] = useState<string | null>(null)
  const [replyInput, setReplyInput] = useState('')
  const [sendingReply, setSendingReply] = useState(false)
  const [replyError, setReplyError] = useState('')
  const [typingStatus, setTypingStatus] = useState<TypingStatus>({ typing: false })
  const [now, setNow] = useState<Date | null>(null)

  const threadStatusRef = useRef<string | null>(null)
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const typingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const armPollRef = useRef<(() => void) | null>(null)
  const viewRef = useRef<View>('closed')
  viewRef.current = view
  const prevViewRef = useRef<View>('closed')

  // Set now after mount so the banner is hidden on first render (no hydration
  // mismatch), then refresh it every 60 seconds while the widget is open.
  useEffect(() => {
    setNow(new Date())
  }, [])

  useEffect(() => {
    if (view === 'closed' || now === null) return
    const timer = setInterval(() => setNow(new Date()), 60 * 1000)
    return () => clearInterval(timer)
  }, [view, now])

  useLayoutEffect(() => {
    if (
      prevViewRef.current === 'closed' &&
      view !== 'closed' &&
      view !== 'thread' &&
      shouldOpenThreadOnOpen({
        prevView: prevViewRef.current,
        view,
        threadStatus: threadStatusRef.current ?? '',
      })
    ) {
      setView('thread')
    }
    prevViewRef.current = view
  }, [view])

  const contacts = handoffResult?.contacts ?? DEFAULT_CONTACTS
  const showBanner = now !== null && shouldShowOfflineBanner(now, view)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let timer: ReturnType<typeof setInterval> | null = null
    let loadThreadInFlight = false

    const loadThread = async ({ initial = false }: { initial?: boolean } = {}) => {
      if (loadThreadInFlight) return
      loadThreadInFlight = true
      setThreadLoading(true)
      try {
        const data = await fetchChloeThread()
        if (cancelled) return
        threadStatusRef.current = data.conversation?.status ?? null
        setThread(
          data.conversation
            ? { status: data.conversation.status, items: data.messages.map(threadItem) }
            : null,
        )
        /* An existing handoff thread opens directly instead of the welcome screen,
           but only if the widget is currently open (never pops the panel open while closed),
           and never for a CLOSED thread. Poll ticks and visibility changes pass
           initial false, so they can never change the view. */
        if (
          !cancelled &&
          shouldOpenThreadOnLoad({
            initial,
            hasConversation: !!data.conversation,
            status: data.conversation?.status ?? '',
            widgetClosed: viewRef.current === 'closed',
          })
        ) {
          setView('thread')
        }
      } catch {
        if (!cancelled) setThread(null)
      } finally {
        loadThreadInFlight = false
        if (!cancelled) setThreadLoading(false)
      }
    }

    const armPoll = () => {
      if (timer) {
        clearInterval(timer)
        timer = null
      }
      if (
        document.visibilityState === 'visible' &&
        (threadStatusRef.current === 'OPEN' || threadStatusRef.current === 'IN_PROGRESS')
      ) {
        timer = setInterval(loadThread, 10000)
      }
    }
    armPollRef.current = armPoll

    loadThread({ initial: true }).then(() => {
      if (!cancelled) armPoll()
    })

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') armPoll()
      else if (timer) {
        clearInterval(timer)
        timer = null
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      cancelled = true
      armPollRef.current = null
      if (timer) clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [enabled])

  /* Poll the visitor typing status while the thread view is open and the tab
     is visible. Stops when the thread is closed or the tab is hidden. */
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let timer: ReturnType<typeof setInterval> | null = null
    let typingInFlight = false

    const pollTyping = async () => {
      if (typingInFlight) return
      typingInFlight = true
      try {
        const status = await fetchChloeTyping()
        if (!cancelled) setTypingStatus(status)
      } catch {
        if (!cancelled) setTypingStatus({ typing: false })
      } finally {
        typingInFlight = false
      }
    }

    const armTypingPoll = () => {
      if (timer) {
        clearInterval(timer)
        timer = null
      }
      if (viewRef.current === 'thread' && document.visibilityState === 'visible') {
        pollTyping()
        timer = setInterval(pollTyping, 3000)
      }
    }

    armTypingPoll()

    const onVisibilityChange = () => armTypingPoll()
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      cancelled = true
      if (timer) clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [enabled, view])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    createChloeSession()
      .then(() => {
        if (cancelled) return
        /* Session is created in the background. It must not change the view:
           the welcome screen stays visible until the visitor sends a message,
           and an existing handoff thread opens the thread view directly. */
        setSessionReady(true)
      })
      .catch(() => {
        if (!cancelled) {
          /* Stay on the welcome screen; contacts are only shown when the
             visitor tries to send or asks for a human. */
          setSessionFailed(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [enabled])

  /* Body scroll lock on mobile while the widget is open. */
  useEffect(() => {
    if (view === 'closed') return
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    if (!window.matchMedia) return

    const mediaQuery = window.matchMedia('(max-width: 639px)')
    if (!mediaQuery.matches) return

    const prevBodyOverflow = document.body.style.overflow
    const prevHtmlOverscroll = document.documentElement.style.overscrollBehavior
    document.body.style.overflow = 'hidden'
    document.documentElement.style.overscrollBehavior = 'none'

    const onChange = (e: MediaQueryListEvent) => {
      if (!e.matches) {
        document.body.style.overflow = prevBodyOverflow
        document.documentElement.style.overscrollBehavior = prevHtmlOverscroll
      } else {
        document.body.style.overflow = 'hidden'
        document.documentElement.style.overscrollBehavior = 'none'
      }
    }
    mediaQuery.addEventListener('change', onChange)

    return () => {
      mediaQuery.removeEventListener('change', onChange)
      document.body.style.overflow = prevBodyOverflow
      document.documentElement.style.overscrollBehavior = prevHtmlOverscroll
    }
  }, [view])

  /* Keyboard offset for the phone panel via visualViewport. */
  useEffect(() => {
    if (view === 'closed') return
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const viewport = window.visualViewport
    if (!viewport) return

    const panel = document.querySelector('[data-testid="chloe-panel"]') as HTMLElement | null
    if (!panel) return

    const mediaQuery = window.matchMedia('(max-width: 639px)')
    if (!mediaQuery.matches) return

    const updateOffset = () => {
      const offset = computeKeyboardOffset({
        layoutHeight: window.innerHeight,
        visualHeight: viewport.height,
        visualOffsetTop: viewport.offsetTop,
      })
      panel.style.setProperty('--chloe-kb', `${offset}px`)
    }

    updateOffset()
    viewport.addEventListener('resize', updateOffset)
    viewport.addEventListener('scroll', updateOffset)

    return () => {
      viewport.removeEventListener('resize', updateOffset)
      viewport.removeEventListener('scroll', updateOffset)
      panel.style.setProperty('--chloe-kb', '0px')
    }
  }, [view])

  const addBotMessage = useCallback((content: string, escalated = false): string => {
    const id = `bot_${Date.now()}`
    setMessages((prev) => [
      ...prev,
      { id, role: 'bot', content, timestamp: new Date(), escalated },
    ])
    return id
  }, [])

  const handleSend = useCallback(
    async (e?: React.FormEvent) => {
      if (e) e.preventDefault()
      const text = input.trim()
      if (!text || sending) return

      const userMessage: ChloeMessage = {
        id: `user_${Date.now()}`,
        role: 'user',
        content: text,
        timestamp: new Date(),
      }
      setMessages((prev) => [...prev, userMessage])
      setInput('')
      setSending(true)
      setError('')

      try {
        const result = await sendChloeMessage(text)
        if (result.sessionExpired) {
          try {
            await createChloeSession()
            const retry = await sendChloeMessage(text)
            if (retry.sessionExpired || !retry.ok) {
              setPreviousView(view)
              setView('contacts')
            }
            addBotMessage(retry.content)
          } catch {
            setPreviousView(view)
            setView('contacts')
          }
          return
        }
        if (!result.ok) {
          setPreviousView(view)
          setView('contacts')
        }
        const botId = addBotMessage(result.content, result.escalated)
        if (result.escalated) {
          const data = await loadEscalationThread()
          if (data) {
            threadStatusRef.current = data.status
            armPollRef.current?.()
            setThread({ status: data.status, items: data.messages.map(threadItem) })
            setViewRequestMessageId(botId)
          }
        }
      } catch {
        setPreviousView(view)
        setView('contacts')
      } finally {
        setSending(false)
      }
    },
    [input, sending, addBotMessage]
  )

  const handleSendReply = useCallback(
    async (e?: React.FormEvent) => {
      if (e) e.preventDefault()
      const text = replyInput.trim()
      if (!text || sendingReply) return

      setSendingReply(true)
      setReplyError('')

      try {
        const result = await sendChloeThreadReply(text)
        if (!result.ok) {
          if (result.code === 'closed') {
            setReplyError('This request has been closed. To get help again, start a new request.')
          } else if (result.code === 'limit') {
            setReplyError(
              'This request has reached its message limit. Please contact us at support@dhreamarket.com or on WhatsApp +44 7869 840464, Mon–Fri 9–6 GMT.',
            )
          } else {
            setReplyError("Couldn't send your reply. Please try again.")
          }
          return
        }
        // Only clear the reply input once the send succeeds.
        setReplyInput('')
        if (thread) {
          setThread({
            status: result.status ?? thread.status,
            items: [
              ...thread.items,
              { id: `visitor_${Date.now()}`, sender: 'visitor', content: text, timestamp: new Date() },
            ],
          })
        }
      } catch {
        setReplyError("Couldn't send your reply. Please try again.")
      } finally {
        setSendingReply(false)
      }
    },
    [replyInput, sendingReply, thread]
  )

  const handleFeedback = useCallback(
    async (messageId: string, helpful: boolean) => {
      if (feedbackSending.has(messageId)) return
      setFeedbackSending((prev) => new Set(prev).add(messageId))
      await sendChloeFeedback(messageId, helpful)
      setFeedbackSending((prev) => {
        const next = new Set(prev)
        next.delete(messageId)
        return next
      })
    },
    [feedbackSending]
  )

  const handleRequestHandoff = useCallback(async () => {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user')
    const message = lastUser ? lastUser.content : 'I would like to talk to human support.'
    const result = await requestChloeHandoff('Human support requested', message)
    setHandoffResult(result)
    if (result.ok) {
      const data = await fetchChloeThread()
      if (data.conversation) {
        threadStatusRef.current = data.conversation.status
        armPollRef.current?.()
        setThread({ status: data.conversation.status, items: data.messages.map(threadItem) })
        setView('thread')
        return
      }
    }
    setView('contacts')
  }, [messages])

  const keyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => handleKeyDown(e, handleSend),
    [handleSend]
  )

  const replyKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        handleSendReply()
      }
    },
    [handleSendReply]
  )

  const onOpen = useCallback(() => setView('welcome'), [])
  const onClose = useCallback(() => setView('closed'), [])
  const onBack = useCallback(() => {
    setView(previousView ?? 'chat')
  }, [previousView])

  if (!enabled) return null

  /* Closed state: show only the launcher, no panel element visible. */
  if (view === 'closed') {
    return <Launcher onOpen={onOpen} />
  }

  return (
    <div data-testid="chloe-panel" className={styles.panel}>
      {showBanner && <OfflineBanner />}
      {view === 'welcome' && (
        <WelcomeView connecting={!sessionReady && !sessionFailed} onStart={() => setView('chat')} />
      )}
      {view === 'chat' ? (
        <ChatView
          messages={messages}
          input={input}
          sending={sending}
          error={error}
          onSend={handleSend}
          onChange={(value) => setInput(value)}
          onKeyDown={keyDown}
          onHandoff={handleRequestHandoff}
          onFeedback={handleFeedback}
          feedbackSending={feedbackSending}
          onClose={onClose}
          onViewThread={() => setView('thread')}
          viewRequestMessageId={viewRequestMessageId}
        />
      ) : null}
      {view === 'thread' ? (
        <ThreadView
          thread={thread ?? { status: '', items: [] }}
          typing={typingStatus}
          replyInput={replyInput}
          sendingReply={sendingReply}
          error={replyError}
          onSendReply={handleSendReply}
          onChange={setReplyInput}
          onKeyDown={replyKeyDown}
          onShowContacts={() => {
            setPreviousView(view)
            setView('contacts')
          }}
          onStartNew={() => setView('welcome')}
          onClose={onClose}
          contacts={contacts}
        />
      ) : null}
      {view === 'contacts' ? (
        <ContactsView
          ticketRef={handoffResult?.ticketRef}
          contacts={contacts}
          onBack={onBack}
          onClose={onClose}
        />
      ) : null}
    </div>
  )
}
