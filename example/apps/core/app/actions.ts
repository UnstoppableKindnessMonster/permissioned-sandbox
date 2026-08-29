'use server'

import { revalidatePath } from 'next/cache'
import { coreDb } from '@repo/db-core'
import { toProject, PROJECT_COLUMNS } from '@repo/db'
import type { Project, ProjectInput } from '@repo/types'

// PROJECT_COLUMNS is a trusted, compile-time list of identifiers (not
// user input), passed through postgres.js's column helper so the column
// list here can never drift from the one the sandbox's grant is scoped to.
const columns = [...PROJECT_COLUMNS]

export async function listProjects(): Promise<Project[]> {
  const rows = await coreDb<Record<string, unknown>[]>`
    SELECT ${coreDb(columns)}
    FROM projects ORDER BY created_at DESC`
  return rows.map(toProject)
}

export async function createProject(input: ProjectInput): Promise<Project> {
  const rows = await coreDb<Record<string, unknown>[]>`
    INSERT INTO projects (name, description)
    VALUES (${input.name}, ${input.description})
    RETURNING ${coreDb(columns)}`
  revalidatePath('/')
  return toProject(rows[0]!)
}

export async function renameProject(id: string, name: string): Promise<number> {
  const result = await coreDb`
    UPDATE projects SET name = ${name}, updated_at = now() WHERE id = ${id}`
  revalidatePath('/')
  return result.count
}

export async function deleteProject(id: string): Promise<number> {
  const result = await coreDb`DELETE FROM projects WHERE id = ${id}`
  revalidatePath('/')
  return result.count
}

export async function markReviewed(id: string): Promise<number> {
  const result = await coreDb`UPDATE projects SET updated_at = now() WHERE id = ${id}`
  revalidatePath('/')
  return result.count
}
