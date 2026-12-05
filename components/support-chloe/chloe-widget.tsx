'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/Button'
import { createChloeSession, requestChloeHandoff, sendChloeFeedback, sendChloeMessage, type ChloeContacts } from '@/components/support-chloe/chloe-api'
import { handleKeyDown } from '@/components/support-chloe/chloe-decisions'

const CHLOE_HEAD_96 = '/support/chloe/chloe-head-96.png'
const CHLOE_HEAD_256 = '/support/chloe/chloe-head-256.png'
const CHLOE_FULL = '/support/chloe/chloe-full.webp'

const GREETING = `Hi, I'm Chloe, Dhream Market's automated Super-Intelligent assistant. How can I help?`

const PRIVACY_NOTICE = `Heads up: Chloe is automated. Please don't type passwords, OTPs, or card details.`

const HOURS_TEXT = 'Mon-Fri 9-6 GMT'

const DEFAULT_CONTACTS = {
  email: 'support@dhreamarket.com',
  phones: ['+233 59 652 2239', '+233 27 935 4362'],
  whatsapp: '+44 7869 840464',
}

type View = 'welcome' | 'chat' | 'contacts'

interface ChloeMessage {
  id: string
  role: 'user' | 'bot'
  content: string
  timestamp: Date
}

function formatTime(date: Date): string {
  return new Date(date).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

export function WelcomeView({ connecting, onStart }: { connecting: boolean; onStart: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center p-6 text-center border border-slate-200 rounded-3xl shadow-xl bg-white">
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
}) {
  return (
    <div className="flex flex-col h-full">
      <div className="bg-gradient-to-r from-deep-navy to-royal-blue text-white p-3 rounded-t-3xl flex items-center justify-between">
        <div className="flex items-center gap-2">
          <img src={CHLOE_HEAD_256} alt="Chloe" className="w-8 h-8 rounded-full object-cover" />
          <div>
            <div className="font-semibold text-xs">Chloe</div>
            <div className="text-xs text-white/80">Dhream Market Support</div>
          </div>
        </div>
        <button
          onClick={onHandoff}
          className="text-xs font-semibold text-white/90 underline underline-offset-4 hover:text-gold transition-colors"
          aria-label="Talk to human support"
        >
          Talk to human support
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3 min-h-[300px] max-h-[360px]">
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

      <div className="p-3 border-t border-slate-200 flex gap-2">
        <p className="text-[10px] text-slate-500 flex-1 leading-relaxed">{PRIVACY_NOTICE}</p>
        <form onSubmit={onSend} className="flex gap-2 flex-1 min-w-0">
          <input
            autoFocus
            type="text"
            value={input}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={sending}
            placeholder="Type a message..."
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
}: {
  ticketRef?: string
  contacts: { email: string; phones: string[]; whatsapp: string }
}) {
  const whatsappHref = `https://wa.me/${contacts.whatsapp.replace(/\D/g, '')}`
  return (
    <div className="flex flex-col items-center justify-center p-6 text-center border border-slate-200 rounded-3xl shadow-xl bg-white min-h-[300px]">
      <h2 className="font-semibold text-deep-navy text-sm md:text-base">Talk to human support</h2>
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
  )
}

export function ChloeWidget({ enabled }: { enabled: boolean }) {
  const [view, setView] = useState<View>('welcome')
  const [sessionReady, setSessionReady] = useState(false)
  const [sessionFailed, setSessionFailed] = useState(false)
  const [messages, setMessages] = useState<ChloeMessage[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [feedbackSending, setFeedbackSending] = useState<Set<string>>(new Set())
  const [handoffResult, setHandoffResult] = useState<{ ok: boolean; ticketRef?: string; contacts?: ChloeContacts } | null>(null)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    createChloeSession()
      .then(() => {
        if (!cancelled) {
          setSessionReady(true)
          setView('chat')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSessionFailed(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [enabled])

  const addBotMessage = useCallback((content: string) => {
    setMessages((prev) => [
      ...prev,
      { id: `bot_${Date.now()}`, role: 'bot', content, timestamp: new Date() },
    ])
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
              setView('contacts')
              return
            }
            addBotMessage(retry.content)
          } catch {
            setView('contacts')
          }
          return
        }
        if (!result.ok) {
          setView('contacts')
          return
        }
        addBotMessage(result.content)
      } catch {
        setView('contacts')
      } finally {
        setSending(false)
      }
    },
    [input, sending, addBotMessage]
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
    setView('contacts')
  }, [messages])

  const keyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => handleKeyDown(e, handleSend),
    [handleSend]
  )

  const contacts = handoffResult?.contacts ?? DEFAULT_CONTACTS

  if (!enabled) return null

  return (
    <div className="fixed right-4 bottom-[calc(88px+env(safe-area-inset-bottom))] md:bottom-20 z-[45] w-full md:w-[360px] max-w-[calc(100vw-40px)] flex flex-col">
      {!sessionReady && !sessionFailed ? (
        <WelcomeView connecting={!sessionReady} onStart={() => setView('chat')} />
      ) : null}
      {sessionFailed ? (
        <ContactsView ticketRef={undefined} contacts={contacts} />
      ) : null}
      {view === 'chat' && sessionReady ? (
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
        />
      ) : null}
      {view === 'contacts' ? (
        <ContactsView ticketRef={handoffResult?.ticketRef} contacts={contacts} />
      ) : null}

      <Button
        onClick={() => setView(view === 'chat' ? 'welcome' : 'chat')}
        className="w-14 h-14 rounded-full shadow-lg bg-gradient-to-r from-royal-blue to-deep-navy hover:shadow-xl relative"
        aria-label={view === 'chat' ? 'Close Chloe support chat' : 'Open Chloe support chat'}
      >
        {view === 'chat' ? (
          <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        ) : (
          <img src={CHLOE_HEAD_96} alt="Chloe" className="w-7 h-7 rounded-full object-cover" />
        )}
      </Button>
    </div>
  )
}
