// Pages and layers (E-08 fills in the layers tree).
export function LeftPanel() {
  return (
    <aside aria-label="Layers" className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white text-sm">
      <section className="border-b border-slate-200 p-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Pages</h2>
        <p className="mt-2 text-slate-700">Page 1</p>
      </section>
      <section className="flex-1 overflow-auto p-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Layers</h2>
        <p className="mt-2 text-slate-400">No layers yet</p>
      </section>
    </aside>
  )
}
