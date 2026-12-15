import { Link } from '@tanstack/react-router'

// Placeholder until the file browser lands (E-02, after the files API F-07).
export function FileBrowser() {
  return (
    <main className="min-h-screen bg-slate-50 text-slate-800">
      <header className="border-b border-slate-200 bg-white px-6 py-3">
        <h1 className="text-lg font-semibold">Fidma</h1>
      </header>
      <section className="p-6">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Recent files</h2>
        <ul className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-4">
          <li>
            <Link
              to="/file/$fileId"
              params={{ fileId: 'scratch' }}
              className="block rounded-lg border border-slate-200 bg-white p-4 hover:border-sky-500"
            >
              <div className="h-24 rounded bg-slate-100" />
              <p className="mt-2 text-sm font-medium">Scratch file</p>
            </Link>
          </li>
        </ul>
      </section>
    </main>
  )
}
