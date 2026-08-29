'use client'

import { useState, useTransition } from 'react'
import { Button } from '@repo/ui'
import { createProject } from './actions'

export function ProjectForm() {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [pending, start] = useTransition()

  return (
    <form
      className="mb-8 flex flex-wrap gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (!name.trim()) return
        start(async () => {
          await createProject({ name, description })
          setName('')
          setDescription('')
        })
      }}
    >
      <input
        value={name} onChange={(e) => setName(e.target.value)} placeholder="Project name"
        className="rounded-md border border-line bg-surface-raised px-3 py-1.5 text-sm"
      />
      <input
        value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Description"
        className="flex-1 rounded-md border border-line bg-surface-raised px-3 py-1.5 text-sm"
      />
      <Button type="submit" disabled={pending}>{pending ? 'Creating…' : 'Create project'}</Button>
    </form>
  )
}
