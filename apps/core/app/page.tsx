import { ProjectCard, Button, ProjectHealthBadge } from '@repo/ui'
import { listProjects, renameProject, deleteProject, markReviewed } from './actions'
import { ProjectForm } from './project-form'

export const dynamic = 'force-dynamic'

export default async function CorePage() {
  const projects = await listProjects()

  return (
    <>
      <h1 className="mb-1 text-xl font-semibold">Core dashboard</h1>
      <p className="mb-6 text-sm text-ink-muted">
        Connected as <code className="font-mono">core_user</code>. Full read and write.
      </p>

      <ProjectForm />

      <div className="grid gap-3 sm:grid-cols-2">
        {projects.map((project) => (
          <ProjectCard
            key={project.id}
            project={project}
            actions={
              <>
                <ProjectHealthBadge project={project} />
                <form action={async () => {
                  'use server'
                  await renameProject(project.id, `${project.name} (edited)`)
                }}>
                  <Button variant="ghost" type="submit">Rename</Button>
                </form>
                <form action={async () => {
                  'use server'
                  await deleteProject(project.id)
                }}>
                  <Button variant="danger" type="submit">Delete</Button>
                </form>
                <form action={async () => {
                  'use server'
                  await markReviewed(project.id)
                }}>
                  <Button variant="ghost" type="submit">Mark reviewed</Button>
                </form>
              </>
            }
          />
        ))}
      </div>
    </>
  )
}
