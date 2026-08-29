import type { ReactNode } from 'react'
import type { Project } from '@repo/types'

export function ProjectCard({ project, actions }: { project: Project; actions?: ReactNode }) {
  return (
    <article className="rounded-[--radius-card] border border-line bg-surface-raised p-4">
      <h3 className="text-base font-semibold text-ink">{project.name}</h3>
      <p className="mt-1 text-sm text-ink-muted">{project.description}</p>
      {actions ? <div className="mt-3 flex flex-wrap gap-2">{actions}</div> : null}
    </article>
  )
}
