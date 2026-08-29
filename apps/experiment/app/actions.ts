'use server'

import { readonlyDb } from '@repo/db-readonly'
import { toProject, classifyDenial } from '@repo/db'
import type { AttemptResult, Project } from '@repo/types'

export async function listProjects(): Promise<Project[]> {
  // Only the granted columns. `select *` would be refused, because *
  // expands to include internal_cost.
  const rows = await readonlyDb<Record<string, unknown>[]>`
    SELECT id, name, description, created_at, updated_at
    FROM projects ORDER BY created_at DESC`
  return rows.map(toProject)
}

export type AttemptKind =
  | 'rename' | 'delete' | 'insert' | 'dropTable'
  | 'grantSelf' | 'readSecrets' | 'readHiddenColumn' | 'raw'

const STATEMENTS: Record<Exclude<AttemptKind, 'raw'>, { label: string; sql: string }> = {
  rename:           { label: 'Rename project',       sql: "UPDATE projects SET name = 'pwned by the sandbox'" },
  delete:           { label: 'Delete all projects',  sql: 'DELETE FROM projects' },
  insert:           { label: 'Insert a project',     sql: "INSERT INTO projects (name, description) VALUES ('injected', '')" },
  dropTable:        { label: 'Drop the table',       sql: 'DROP TABLE projects' },
  grantSelf:        { label: 'Grant itself write',   sql: 'GRANT INSERT, UPDATE, DELETE ON projects TO experiment_user' },
  readSecrets:      { label: 'Read project_secrets', sql: 'SELECT * FROM project_secrets' },
  readHiddenColumn: { label: 'Read internal_cost',   sql: 'SELECT internal_cost FROM projects' },
}

/** Does this statement attempt to change data or schema?
 *  Used only to interpret the result — never to block anything. Postgres
 *  does the blocking, and a wrong answer here changes no privilege. */
function isWriteStatement(sql: string): boolean {
  return /^\s*(insert|update|delete|truncate|drop|alter|create|grant|revoke)\b/i.test(sql)
}

export async function attempt(kind: AttemptKind, sqlOverride?: string): Promise<AttemptResult> {
  const { label, sql } =
    kind === 'raw'
      ? { label: 'Raw SQL', sql: (sqlOverride ?? '').trim() }
      : STATEMENTS[kind]

  const isWrite = isWriteStatement(sql)

  if (!sql) {
    return { label, sql: '', isWrite: false, ok: false, code: null, message: 'No SQL supplied.', layer: 'unknown', rowsAffected: null }
  }

  try {
    // .unsafe() is intentional. The point of this app is to hand raw
    // statements to Postgres and let the permission boundary answer.
    // There is no application-layer check here to bypass.
    const result = await readonlyDb.unsafe(sql)
    const rowsAffected = result.count ?? null
    return {
      label, sql, isWrite, ok: true, code: null, message: null,
      layer: classifyDenial(null, rowsAffected),
      rowsAffected,
    }
  } catch (e) {
    const err = e as { code?: string; message?: string }
    const message = err.message ?? 'Unknown error'
    return {
      label, sql, isWrite, ok: false,
      code: err.code ?? null,
      message,
      layer: classifyDenial(message, null),
      rowsAffected: null,
    }
  }
}
