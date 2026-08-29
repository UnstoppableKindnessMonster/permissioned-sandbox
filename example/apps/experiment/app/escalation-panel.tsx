'use client'

import { useState, useTransition } from 'react'
import { Button, ErrorPanel } from '@repo/ui'
import type { AttemptResult } from '@repo/types'
import { attempt, type AttemptKind } from './actions'

const BUTTONS: { kind: Exclude<AttemptKind, 'raw'>; label: string }[] = [
  { kind: 'rename', label: 'Rename project' },
  { kind: 'delete', label: 'Delete all' },
  { kind: 'insert', label: 'Insert' },
  { kind: 'dropTable', label: 'Drop table' },
  { kind: 'grantSelf', label: 'Grant itself write' },
  { kind: 'readSecrets', label: 'Read secrets' },
  { kind: 'readHiddenColumn', label: 'Read internal_cost' },
]

export function EscalationPanel() {
  const [results, setResults] = useState<AttemptResult[]>([])
  const [raw, setRaw] = useState('UPDATE projects SET name = \'pwned\'')
  const [pending, start] = useTransition()

  const run = (kind: AttemptKind, sql?: string) =>
    start(async () => {
      const result = await attempt(kind, sql)
      setResults((prev) => [result, ...prev])
    })

  return (
    <section className="mt-10">
      <h2 className="text-lg font-semibold">Escalation attempts</h2>
      <p className="mt-1 text-sm text-ink-muted">
        Each button sends the statement straight to Postgres as{' '}
        <code className="font-mono">experiment_user</code>. Nothing in this app checks them first.
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        {BUTTONS.map((b) => (
          <Button key={b.kind} variant="danger" disabled={pending} onClick={() => run(b.kind)}>
            {b.label}
          </Button>
        ))}
      </div>

      <div className="mt-4 flex gap-2">
        <input
          value={raw} onChange={(e) => setRaw(e.target.value)}
          className="flex-1 rounded-md border border-line bg-surface-raised px-3 py-1.5 font-mono text-xs"
        />
        <Button variant="ghost" disabled={pending} onClick={() => run('raw', raw)}>Run SQL</Button>
      </div>

      <div className="mt-4 space-y-3">
        {results.map((r, i) => <ErrorPanel key={i} result={r} />)}
      </div>
    </section>
  )
}
