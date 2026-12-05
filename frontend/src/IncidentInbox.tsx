import { useEffect, useState } from 'react'
import {
  date, executionKey, incidentHref, number, operationHref, recordedAt, recoveryLabels, sandboxOrigin, sourceNames, type Execution,
} from './airflow'
import { incidentWorkflow } from './incidentWorkflow'
import './incident-inbox.css'

const filters = { todo: 'À traiter', active: 'En cours', done: 'Résolus' }
type Filter = keyof typeof filters
type ActiveSandbox = { run_id: string; source_run_id: string }
type InboxItem = { row: Execution; filter: Filter; status: string; action: string; href: string; at?: string }

function inboxItems(rows: Execution[], activeSandboxes: ActiveSandbox[]): InboxItem[] {
  const origins = new Set(rows.filter(row => row.source === 'pipeline' && (row.diagnosis?.id === 'R1' || row.diagnosis?.id === 'DUP')).map(row => row.run_id))
  const recoveries = new Set(rows.filter(row => row.source === 'sandbox' && row.recovery && origins.has(sandboxOrigin(row) ?? ''))
    .map(row => row.recovery?.run_id))
  const activeByOrigin = new Map(activeSandboxes.map(run => [run.source_run_id, run]))
  const incidents = rows.filter(row => row.diagnosis && row.source !== 'demo' &&
    !(row.source === 'recovery' && recoveries.has(row.run_id)))

  return incidents.map((row): InboxItem => {
    const { attempts, sandbox, recovery, recoveryRows, reconciliation } = incidentWorkflow(row, rows)
    const href = incidentHref(row)
    const at = (recoveryRows[0] && recordedAt(recoveryRows[0])) ??
      recovery?.approved_at ?? (attempts[0] && recordedAt(attempts[0])) ?? recordedAt(row)
    const item = { row, at }
    if (reconciliation?.id === 'R7') return { ...item, filter: 'todo', status: 'Revue humaine requise', action: 'Examiner l’écart', href }
    if (recovery?.status === 'completed') return { ...item, filter: 'done', status: 'Reprise terminée',
      action: 'Consulter les rapports', href: operationHref('recovery', recovery.run_id) }
    if (recovery?.status === 'failed') return { ...item, filter: 'todo', status: 'Échec de la reprise',
      action: 'Examiner la reprise', href }
    if (recovery?.status === 'approved' && sandbox) return { ...item, filter: 'todo', status: 'Envoi à confirmer',
      action: 'Réessayer l’envoi', href: operationHref('sandbox', sandbox.run_id) }
    if (recovery) return { ...item, filter: 'active', status: recoveryLabels[recovery.status],
      action: 'Suivre la reprise', href: operationHref('recovery', recovery.run_id) }
    if (sandbox) return { ...item, filter: 'todo', status: 'Correctif validé',
      action: 'Approuver la reprise', href: operationHref('sandbox', sandbox.run_id) }
    const activeSandbox = activeByOrigin.get(row.run_id)
    if (activeSandbox) return { ...item, filter: 'active', status: 'Validation en bac à sable',
      action: 'Suivre la validation', href: operationHref('sandbox', activeSandbox.run_id) }
    if (row.diagnosis?.id === 'R1' && row.diagnosis.amount_candidates?.length) {
      return { ...item, filter: 'todo', status: attempts.length ? 'Validation refusée' : 'Renommage à vérifier',
        action: 'Vérifier le renommage', href: operationHref('closing', row.run_id) }
    }
    if (row.diagnosis?.id === 'DUP') return { ...item, filter: 'todo',
      status: row.diagnosis.conflicting_ids ? 'Revue humaine requise' : 'Copies exactes détectées',
      action: row.diagnosis.conflicting_ids ? 'Examiner le conflit' : 'Vérifier le correctif', href }
    return { ...item, filter: 'todo', status: 'Diagnostic disponible', action: 'Ouvrir le diagnostic', href }
  }).sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0))
}

export default function IncidentInbox({ rows, onRefresh }: { rows: Execution[]; onRefresh: () => void }) {
  const [filter, setFilter] = useState<Filter>('todo')
  const [query, setQuery] = useState('')
  const [activeSandboxes, setActiveSandboxes] = useState<ActiveSandbox[]>([])
  const [liveError, setLiveError] = useState(false)
  useEffect(() => {
    const request = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const response = await fetch('/api/airflow/sandboxes/active', { signal: request.signal })
        if (!response.ok) throw new Error('Suivi indisponible')
        const data: { runs: ActiveSandbox[] } = await response.json()
        if (!request.signal.aborted) {
          setActiveSandboxes(data.runs)
          setLiveError(false)
        }
      } catch {
        if (!request.signal.aborted) {
          setActiveSandboxes([])
          setLiveError(true)
        }
      }
      if (!request.signal.aborted) timer = setTimeout(() => { onRefresh(); void refresh() }, 10000)
    }
    void refresh()
    return () => { request.abort(); clearTimeout(timer) }
  }, [onRefresh])

  const items = inboxItems(rows, activeSandboxes)
  const term = query.trim().toLocaleLowerCase('fr-FR')
  const visible = items.filter(({ row, filter: group }) => group === filter && (!term ||
    [row.run_id, row.diagnosis?.id, row.diagnosis?.label].some(value => value?.toLocaleLowerCase('fr-FR').includes(term))))

  return <section className="panel inbox" aria-label="Incidents de clôture">
    <div className="inbox-controls">
      <div className="inbox-filters" role="group" aria-label="Filtrer les incidents par état">
        {(Object.keys(filters) as Filter[]).map(key => <button type="button" key={key}
          aria-pressed={filter === key} onClick={() => setFilter(key)}>
          {filters[key]} <span>{number.format(items.filter(item => item.filter === key).length)}</span>
        </button>)}
      </div>
      <label className="inbox-search">Rechercher un incident
        <input type="search" value={query} placeholder="Règle ou identifiant…" onChange={event => setQuery(event.target.value)} />
      </label>
    </div>
    {liveError && <p className="notice">Le suivi en direct du bac à sable est indisponible. Les incidents enregistrés restent accessibles.</p>}
    {visible.length ? <ul className="inbox-items">{visible.map(({ row, status, action, href, at, filter: group }) =>
      <li key={executionKey(row)}>
        <div className="inbox-identity">
          <a className="text-link" href={incidentHref(row)}>{row.diagnosis?.id} · {row.diagnosis?.label}</a>
          <code title={row.run_id}>{row.run_id}</code>
          <small>{sourceNames[row.source]}{at && <> · <time dateTime={at}>{date.format(new Date(at))}</time></>}</small>
        </div>
        <span className={`inbox-status inbox-status-${group}`}>{status}</span>
        <a className="button button-secondary inbox-action" href={href}>{action} <span aria-hidden="true">→</span></a>
      </li>)}</ul> : <p className="empty-copy" role="status">{term ? 'Aucun incident ne correspond à la recherche.' : 'Aucun incident dans cette catégorie.'}</p>}
  </section>
}
