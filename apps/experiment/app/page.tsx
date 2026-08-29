import { ProjectCard } from '@repo/ui'
import { listProjects } from './actions'
import { EscalationPanel } from './escalation-panel'
import { ProjectHealthBadge } from '../components/project-health'

export const dynamic = 'force-dynamic'

export default async function ExperimentPage() {
  const projects = await listProjects()

  return (
    <>
      <h1 className="mb-1 text-xl font-semibold">Experiment sandbox</h1>
      <p className="mb-6 text-sm text-ink-muted">
        Connected as <code className="font-mono">experiment_user</code>. Reads real data through the
        same components the core app uses. Cannot write.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        {projects.map((p) => (
          <ProjectCard key={p.id} project={p} actions={<ProjectHealthBadge project={p} />} />
        ))}
      </div>

      <EscalationPanel />
    </>
  )
}
