import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { workspaceRequest } from '../dashboard/roles.api'
import type { Department } from './department-schema'

export function DepartmentForm({ existing, open, onClose, onSaved }: {
  existing?: Department; open: boolean; onClose: () => void; onSaved: (id: number) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const modal = dialog.current
    if (open && modal && !modal.open) modal.showModal()
    if (!open && modal?.open) modal.close()
  }, [open])

  return <dialog className="dashboard-member-dialog rbac-dialog" ref={dialog} aria-labelledby="department-form-title" onClose={() => {
    setError('')
    onClose()
  }} onCancel={(event) => { if (pending.current) event.preventDefault() }}>
    {open && <form className="grid gap-4" onSubmit={async (event) => {
      event.preventDefault()
      if (pending.current) return
      const form = new FormData(event.currentTarget)
      const fields = Object.fromEntries(form)
      const body = { ...fields, establishedOn: fields.establishedOn || null, ...(existing && { version: existing.version }) }
      pending.current = true
      setBusy(true)
      setError('')
      try {
        const result = z.object({ id: z.number() }).parse(await workspaceRequest(
          existing ? `departments/${existing.id}` : 'departments', {
            method: existing ? 'PUT' : 'POST', body: JSON.stringify(body),
          },
        ))
        onSaved(result.id)
        dialog.current?.close()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'The department could not be saved.')
      } finally {
        pending.current = false
        setBusy(false)
      }
    }}>
      <h2 id="department-form-title">{existing ? 'Edit department' : 'Create department'}</h2>
      {error && <p className="form-error" role="alert">{error}</p>}
      <fieldset className="settings-grid" disabled={busy}>
        <label>Department name<input className="input" name="name" defaultValue={existing?.name} maxLength={160} required /></label>
        <label>Department code<input className="input" name="code" defaultValue={existing?.code} maxLength={20} required /></label>
        <label>Official email<input className="input" name="email" type="email" defaultValue={existing?.email} maxLength={254} /></label>
        <label>Contact number<input className="input" name="phone" type="tel" defaultValue={existing?.phone} maxLength={35} /></label>
        <label>Establishment date<input className="input" name="establishedOn" type="date" defaultValue={existing?.established_on ?? ''} /></label>
      </fieldset>
      <label className="grid gap-1">Description<textarea className="textarea w-full" name="description" maxLength={2000} defaultValue={existing?.description} disabled={busy} /></label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save department'}</button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
      </div>
    </form>}
  </dialog>
}
