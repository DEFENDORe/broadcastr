// A question with a few answers, each with a line on what it does: for when "are you sure?" isn't
// enough (two recordings at once, a recording that needs the stream being watched). One look for
// mouse, touch and controller. For a plain yes or no there is ask.ts, which is this with two buttons side by side.

import { useEffect, useRef } from 'react'
import { createStore, useStore } from '../lib/store'
import { Icon } from './Icon'
import { CloseX } from './CloseX'

export interface Answer<T> { value: T, label: string, hint?: string, icon: string, danger?: boolean }
interface Question<T> {
  title: string
  body: string
  answers: Answer<T>[]
  /** The answer the highlight starts on (the first) */
  first?: T
  /** A yes or no that somebody's own press led to: two plain buttons */
  short?: boolean
  /** Goes away by itself at this time, unanswered */
  until?: number
}
interface Open extends Question<unknown> { done: (value: unknown) => void, since: number }

/** It can appear while someone is pressing buttons for something else: presses this soon aren't an answer (ms) */
const TOO_SOON = 700
/** Nor is the second half of a double click on what led to the question */
const TWICE = 250

const store = createStore<{ open: Open | null }>({ open: null })

export const asking = () => !!store.get().open

/** Asks, and resolves to the answer's value (undefined: closed without one) */
export function askWhich<T> (q: Question<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    store.get().open?.done(undefined)
    const open: Open = {
      ...q,
      since: Date.now(),
      done: (value) => {
        clearTimeout(timer)
        if (store.get().open === open) store.set({ open: null })
        resolve(value as T | undefined)
      },
    }
    const timer = q.until ? setTimeout(() => open.done(undefined), Math.max(0, q.until - Date.now())) : undefined
    store.set({ open })
  })
}

export function QuestionBox () {
  const q = useStore(store, (s) => s.open)
  const first = useRef<HTMLButtonElement>(null)
  useEffect(() => { first.current?.focus({ preventScroll: true }) }, [q])
  if (!q) return null
  const start = Math.max(0, q.answers.findIndex((a) => a.value === q.first))
  const answer = (value: unknown) => { if (Date.now() - q.since > (q.short ? TWICE : TOO_SOON)) q.done(value) }
  return (
    <div
      className="dialog-backdrop question-backdrop"
      onClick={(e) => { if (e.target === e.currentTarget) answer(undefined) }}
    >
      <div className="dialog question" role="dialog" aria-label={q.title} data-nav-scope>
        <CloseX onClose={() => answer(undefined)} />
        <h2>{q.title}</h2>
        {q.body && <p className="muted">{q.body}</p>}
        <div className={q.short ? 'question-short' : 'question-answers'}>
          {q.answers.map((a, i) => (
            <button
              key={a.label}
              ref={i === start ? first : undefined}
              data-nav-default={i === start || undefined}
              className={!q.short ? 'question-answer' : a.danger ? 'btn danger' : a.value ? 'btn' : 'btn ghost'}
              onClick={() => answer(a.value)}
            >
              {q.short ? a.label : <>
                <Icon name={a.icon} size={18} />
                <span><b>{a.label}</b>{a.hint && <small className="muted">{a.hint}</small>}</span>
              </>}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
