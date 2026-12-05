import { useRef, useState } from 'react'
import { airflowPost, operationHref } from './airflow'

export default function SandboxLaunch({ sourceRunId }: { sourceRunId: string }) {
  const requestId = useRef<string>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function launch() {
    requestId.current ??= crypto.randomUUID()
    setPending(true)
    setError('')
    try {
      const { run_id } = await airflowPost('sandboxes', {
        request_id: requestId.current, source_run_id: sourceRunId, confirm_mapping: true,
      })
      window.location.hash = operationHref('sandbox', run_id)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Impossible de lancer le bac à sable.')
    } finally {
      setPending(false)
    }
  }

  return <div className="sandbox-launch">
    <p>Confirmer le renommage <code>amount_renamed</code> → <code>amount</code> sur une copie des données.</p>
    <button className="button button-primary" onClick={() => void launch()} disabled={pending}>
      {pending ? 'Lancement…' : 'Valider en bac à sable'}
    </button>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
  </div>
}
