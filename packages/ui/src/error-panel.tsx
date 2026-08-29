import type { AttemptResult, DenialLayer } from '@repo/types'

const LAYER_LABEL: Record<DenialLayer, string> = {
  grant: 'GRANT',
  rls: 'RLS',
  silent: 'RLS (silent)',
  none: 'NOT BLOCKED',
  unknown: 'UNKNOWN',
}

const LAYER_NOTE: Record<DenialLayer, string> = {
  grant: 'experiment_user holds no privilege for this statement.',
  rls: 'No permissive policy exists for this command, so WITH CHECK refused the row.',
  silent: 'Row-Level Security made the rows invisible, so the statement succeeded against nothing. No error is raised for UPDATE or DELETE.',
  none: 'The statement took effect.',
  unknown: 'The database refused for a reason unrelated to the permission boundary.',
}

export function ErrorPanel({ result }: { result: AttemptResult }) {
  // layer 'none' means the statement took effect. That is correct for a read
  // and a breach for a write, which is why isWrite exists.
  const breached = result.layer === 'none' && result.isWrite
  const allowedRead = result.layer === 'none' && !result.isWrite
  return (
    <div className={`rounded-[--radius-card] border p-4 ${breached ? 'border-danger bg-danger-soft' : 'border-line bg-surface'}`}>
      <div className="flex items-center gap-2">
        <span className="rounded bg-ink px-1.5 py-0.5 font-mono text-xs text-surface">
          {allowedRead ? 'ALLOWED' : LAYER_LABEL[result.layer]}
        </span>
        <span className="text-sm font-medium text-ink">{result.label}</span>
        {result.code ? (
          <span className="ml-auto font-mono text-xs text-ink-muted">{result.code}</span>
        ) : null}
      </div>

      <pre className="mt-3 overflow-x-auto rounded bg-surface p-2 font-mono text-xs text-ink-muted">
        {result.sql}
      </pre>

      {result.message ? (
        <p className="mt-2 font-mono text-xs text-ink">{result.message}</p>
      ) : null}

      {result.rowsAffected !== null ? (
        <p className="mt-2 font-mono text-xs text-ink">{result.rowsAffected} rows affected</p>
      ) : null}

      <p className="mt-2 text-xs text-ink-muted">
        {allowedRead
          ? 'Reads are permitted. The boundary is on writes.'
          : breached
            ? 'The statement took effect. If you are seeing this in the sandbox, the boundary has failed.'
            : LAYER_NOTE[result.layer]}
      </p>
    </div>
  )
}
