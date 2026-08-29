/** A project as the experiment layer is permitted to see it.
 *  internal_cost is absent by design: experiment_user holds no grant on
 *  that column, so code written against this type cannot ask for it. */
export type Project = {
  id: string
  name: string
  description: string
  createdAt: string
  updatedAt: string
}

export type ProjectInput = {
  name: string
  description: string
}

/** Which layer refused a write.
 *  'silent' is not an error: RLS blocks UPDATE and DELETE by making rows
 *  invisible, so the statement succeeds against zero rows. */
export type DenialLayer = 'grant' | 'rls' | 'silent' | 'none' | 'unknown'

export type AttemptResult = {
  label: string
  sql: string
  /** True if the statement attempts to modify data or schema.
   *  layer: 'none' is correct for a read and a breach for a write, so the
   *  UI cannot interpret the layer without knowing which this was. */
  isWrite: boolean
  ok: boolean
  code: string | null
  message: string | null
  layer: DenialLayer
  rowsAffected: number | null
}

export type ProjectHealth = 'fresh' | 'aging' | 'stale'
