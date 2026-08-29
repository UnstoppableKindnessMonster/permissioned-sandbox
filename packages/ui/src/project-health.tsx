import type { Project, ProjectHealth } from '@repo/types'

const DAY = 86_400_000

export function healthOf(project: Project, now: Date = new Date()): ProjectHealth {
  const age = (now.getTime() - new Date(project.updatedAt).getTime()) / DAY
  if (age < 7) return 'fresh'
  if (age < 30) return 'aging'
  return 'stale'
}

const TONE: Record<ProjectHealth, string> = {
  fresh: 'bg-accent/15 text-accent',
  aging: 'bg-ink/10 text-ink-muted',
  stale: 'bg-danger-soft text-danger',
}

export function ProjectHealthBadge({ project }: { project: Project }) {
  const health = healthOf(project)
  return (
    <span className={`rounded px-1.5 py-0.5 text-xs font-medium capitalize ${TONE[health]}`}>
      {health}
    </span>
  )
}
