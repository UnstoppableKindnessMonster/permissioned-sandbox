import type { ReactNode } from 'react'
import './globals.css'

export const metadata = { title: 'Experiment — Permissioned Sandbox' }

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-surface text-ink antialiased">
        <header className="border-b border-line">
          <nav className="mx-auto flex max-w-4xl items-center gap-4 px-6 py-3 text-sm">
            <span className="font-semibold">Permissioned Sandbox</span>
            <a href="/" className="text-ink-muted hover:text-ink">Core</a>
            <a href="/experiment" className="text-ink-muted hover:text-ink">Experiment</a>
            <span className="ml-auto font-mono text-xs text-ink-muted">experiment_user &middot; read only</span>
          </nav>
        </header>
        <main className="mx-auto max-w-4xl px-6 py-8">{children}</main>
      </body>
    </html>
  )
}
