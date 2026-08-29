import postgres from 'postgres'
import type { DenialLayer, Project } from '@repo/types'

export const TABLES = {
  projects: 'projects',
  projectSecrets: 'project_secrets',
} as const

/** The columns experiment_user holds a grant on. `select *` is denied,
 *  because * expands to include internal_cost. */
export const PROJECT_COLUMNS = ['id', 'name', 'description', 'created_at', 'updated_at'] as const

export function connect(url: string) {
  return postgres(url, { onnotice: () => {}, max: 5 })
}

export function toProject(row: Record<string, unknown>): Project {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ''),
    createdAt: new Date(row.created_at as string).toISOString(),
    updatedAt: new Date(row.updated_at as string).toISOString(),
  }
}

/** Identify which layer refused a write.
 *
 *  Both layers raise SQLSTATE 42501, so the code cannot distinguish them —
 *  only the message can. And RLS refuses UPDATE/DELETE without raising at
 *  all: the rows are invisible, so the statement succeeds against zero of
 *  them. That case arrives here as (null, 0). */
export function classifyDenial(
  message: string | null,
  rowsAffected: number | null,
): DenialLayer {
  if (message === null) {
    if (rowsAffected === 0) return 'silent'
    if (rowsAffected !== null && rowsAffected > 0) return 'none'
    return 'unknown'
  }
  if (/violates row-level security policy/i.test(message)) return 'rls'
  if (/permission denied|must be owner|no privilege/i.test(message)) return 'grant'
  return 'unknown'
}
