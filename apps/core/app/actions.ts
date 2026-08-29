'use server'

import { revalidatePath } from 'next/cache'
import { coreDb } from '@repo/db-core'
import { toProject } from '@repo/db'
import type { Project, ProjectInput } from '@repo/types'

export async function listProjects(): Promise<Project[]> {
  const rows = await coreDb<Record<string, unknown>[]>`
    SELECT id, name, description, created_at, updated_at
    FROM projects ORDER BY created_at DESC`
  return rows.map(toProject)
}

export async function createProject(input: ProjectInput): Promise<Project> {
  const rows = await coreDb<Record<string, unknown>[]>`
    INSERT INTO projects (name, description)
    VALUES (${input.name}, ${input.description})
    RETURNING id, name, description, created_at, updated_at`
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
