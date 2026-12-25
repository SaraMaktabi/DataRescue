import { useRef, useState } from 'react'
import { airflowPost, operationHref } from './airflow'
import { useRights } from './auth'

export default function SandboxLaunch({ sourceRunId, candidates, suggestions, onLaunched, deduplicate = false }: {
  sourceRunId: string; candidates: string[]; suggestions: string[]; onLaunched?: (runId: string) => void; deduplicate?: boolean
}) {
  const { operate } = useRights()
  const requestId = useRef<string>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState(suggestions.length === 1 ? suggestions[0] : '')

  async function launch() {
    requestId.current ??= crypto.randomUUID()
    setPending(true)
    setError('')
    try {
      const { run_id } = await airflowPost('sandboxes', {
        request_id: requestId.current, source_run_id: sourceRunId, confirm_mapping: true,
        ...(deduplicate ? { repair_kind: 'deduplicate' } : { source_column: selected }),
      })
      if (onLaunched) onLaunched(run_id)
      else window.location.hash = operationHref('sandbox', run_id)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Impossible de lancer le bac à sable.')
    } finally {
      setPending(false)
    }
  }

  if (!operate) return <p className="role-note">Un opérateur ou un responsable peut lancer ce test.</p>

  return <div className="sandbox-launch">
    {!deduplicate && <label>Colonne à renommer en <code>amount</code>
      <select value={selected} disabled={pending} onChange={event => {
        requestId.current = null
        setSelected(event.target.value)
        setError('')
      }}>
        <option value="">Choisir une colonne</option>
        {candidates.map(column => <option key={column} value={column}>
          {column}{suggestions.includes(column) ? ' (nom reconnu)' : ''}
        </option>)}
      </select>
    </label>}
    {suggestions.length > 1 && <p>Plusieurs noms correspondent au montant. Vérifie la colonne auprès de la source.</p>}
    <button className="button button-primary" onClick={() => void launch()} disabled={pending || (!deduplicate && !selected)}>
      {pending ? 'Lancement…' : 'Valider en bac à sable'}
    </button>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
  </div>
}
