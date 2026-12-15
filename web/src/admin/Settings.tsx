import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { throwIfError, type Schemas } from '../api/client.ts'
import { errorMessage, useApi } from '../files/api.ts'

type View = Schemas['Settings']
type Field = Schemas['SettingField']
type Section = Schemas['SettingsSection']

const key = ['admin', 'settings'] as const

/**
 * Installation settings that admins change in the app (F-11): email, the
 * assistant and MCP, backups, storage and sign-in. A setting whose
 * environment variable is set on the server is shown but locked.
 */
export function Settings({ admin }: { admin: boolean }) {
  const client = useApi()
  const settings = useQuery({
    queryKey: key,
    queryFn: async () => throwIfError(await client.GET('/admin/settings', {})),
    enabled: admin,
  })
  if (!admin) return <p className="p-6 text-sm text-slate-500">Only admins can change settings.</p>
  return (
    <section aria-label="Settings" className="max-w-3xl p-4 md:p-6">
      <h1 className="mb-1 text-xl font-semibold">Settings</h1>
      <p className="mb-4 text-sm text-slate-500">Changes take effect as soon as you save. An environment variable set on the server wins over what you save here.</p>
      {settings.isPending && <p className="text-sm text-slate-500">Loading…</p>}
      {settings.error && <p className="text-sm text-red-600">{errorMessage(settings.error)}</p>}
      {settings.data && !settings.data.secretsEnabled && (
        <p className="mb-4 rounded bg-amber-50 p-3 text-sm text-amber-900">
          Passwords and keys cannot be saved until FIDMA_SECRET_KEY is set on the server. It encrypts them in the database.
        </p>
      )}
      {settings.data?.sections.map((s) => <SectionForm key={s.id} section={s} view={settings.data} />)}
    </section>
  )
}

function SectionForm({ section, view }: { section: Section; view: View }) {
  const client = useApi()
  const qc = useQueryClient()
  // Changed values by key; a key that is absent keeps its saved value.
  const [draft, setDraft] = useState<Record<string, string>>({})
  const save = useMutation({
    mutationFn: async (values: Record<string, string>) => throwIfError(await client.PUT('/admin/settings', { body: { values } })),
    onSuccess: (data) => {
      qc.setQueryData(key, data)
      setDraft({})
    },
  })
  const current = (k: string) => (k in draft ? draft[k] : (view.values[k]?.value ?? ''))
  const set = (k: string, v: string) => {
    save.reset()
    setDraft((d) => ({ ...d, [k]: v }))
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate(draft)
  }
  const providerIds = section.id === 'signin' ? splitList(current('FIDMA_OIDC_PROVIDERS')) : []
  return (
    <form onSubmit={submit} aria-label={section.title} className="mb-6 rounded border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold">{section.title}</h2>
      {section.description && <p className="mb-3 text-sm text-slate-500">{section.description}</p>}
      <div className="flex flex-col gap-3">
        {section.fields.map((f) => (
          <FieldInput key={f.key} field={f} view={view} value={current(f.key)} changed={f.key in draft} onChange={(v) => set(f.key, v)} />
        ))}
        {providerIds.map((id) => (
          <fieldset key={id} className="rounded border border-slate-200 p-3">
            <legend className="px-1 text-sm font-medium">Identity provider {id}</legend>
            <div className="flex flex-col gap-3">
              {view.providerFields.map((pf) => {
                const k = `FIDMA_OIDC_${id.toUpperCase()}_${pf.key}`
                return <FieldInput key={k} field={{ ...pf, key: k }} view={view} value={current(k)} changed={k in draft} onChange={(v) => set(k, v)} />
              })}
            </div>
          </fieldset>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <button
          type="submit"
          aria-label={`Save ${section.title.toLowerCase()}`}
          disabled={save.isPending || Object.keys(draft).length === 0}
          className="rounded bg-sky-600 px-3 py-1 text-sm text-white hover:bg-sky-700 disabled:opacity-50"
        >
          Save
        </button>
        {save.isSuccess && <span className="text-sm text-green-700">Saved and in effect</span>}
        {save.error && <span className="text-sm text-red-600">{errorMessage(save.error)}</span>}
      </div>
    </form>
  )
}

function splitList(v: string) {
  return v
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[a-z][a-z0-9_]*$/.test(s))
}

const input = 'w-full rounded border border-slate-300 px-2 py-1 text-sm disabled:bg-slate-100 disabled:text-slate-500'

function FieldInput({ field, view, value, changed, onChange }: { field: Field; view: View; value: string; changed: boolean; onChange: (v: string) => void }) {
  const state = view.values[field.key] ?? { value: '', set: false, locked: false }
  const id = `setting-${field.key}`
  const disabled = state.locked || (field.secret && !view.secretsEnabled)
  let control
  if (field.secret) {
    control = (
      <div className="flex gap-2">
        <input
          id={id}
          type="password"
          autoComplete="new-password"
          className={input}
          disabled={disabled}
          value={value}
          placeholder={state.set && !changed ? 'Saved; type to replace' : ''}
          onChange={(e) => onChange(e.target.value)}
        />
        {state.set && !state.locked && (
          <button type="button" className="shrink-0 text-xs text-slate-500 hover:text-red-700" onClick={() => onChange('')}>
            Remove
          </button>
        )}
      </div>
    )
  } else if (field.kind === 'bool' || field.kind === 'select') {
    const options = field.kind === 'bool' ? ['', 'true', 'false'] : (field.options ?? [])
    control = (
      <select id={id} className={input} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
        {!options.includes('') && <option value="">Default{field.default ? ` (${field.default})` : ''}</option>}
        {options.map((o) => (
          <option key={o} value={o}>
            {o === '' ? (field.kind === 'bool' ? `Default${field.default ? ` (${field.default === 'true' ? 'on' : 'off'})` : ''}` : field.default ? `Default (${field.default})` : 'Off') : field.kind === 'bool' ? (o === 'true' ? 'On' : 'Off') : o}
          </option>
        ))}
      </select>
    )
  } else {
    control = (
      <input
        id={id}
        type={field.kind === 'number' ? 'number' : 'text'}
        className={input}
        disabled={disabled}
        value={value}
        placeholder={field.default ?? ''}
        onChange={(e) => onChange(e.target.value)}
      />
    )
  }
  return (
    <div className="grid grid-cols-1 items-start gap-1 sm:grid-cols-[12rem_1fr] sm:gap-3">
      <label htmlFor={id} className="pt-1 text-sm">
        {field.label}
        <span className="block font-mono text-[10px] text-slate-400">{field.key}</span>
      </label>
      <div>
        {control}
        {state.locked && <p className="mt-1 text-xs text-amber-700">Set by an environment variable on the server.</p>}
        {field.help && <p className="mt-1 text-xs text-slate-500">{field.help}</p>}
      </div>
    </div>
  )
}
