import { useEffect, useState } from 'react'
import { useUser } from './auth'
import { date, executionKey, incidentHref, number, sourceNames, type Execution } from './airflow'
import { inboxItems, incidentTitle, isTestIncident, loadActiveSandboxes, type ActiveSandbox, type InboxFilter } from './incidentWorkflow'
import './incident-inbox.css'

const filters = { todo: 'À traiter', active: 'En cours', done: 'Clos' }
const ruleHints: Record<string, string> = {
  R1: 'Règle R1 · schéma', DUP: 'Règle doublons', R3: 'Règle R3 · fichier source',
  R4: 'Règle R4 · mémoire', R6: 'Règle R6 · montants manquants', R7: 'Règle R7 · réconciliation, escalade obligatoire',
  UNKNOWN: 'Aucune règle applicable · agent LLM',
}

export default function IncidentInbox({ rows, onRefresh }: { rows: Execution[]; onRefresh: () => void }) {
  const user = useUser()
  const [filter, setFilter] = useState<InboxFilter>('todo')
  const [query, setQuery] = useState('')
  const [activeSandboxes, setActiveSandboxes] = useState<ActiveSandbox[]>([])
  const [liveError, setLiveError] = useState(false)
  useEffect(() => {
    const request = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const runs = await loadActiveSandboxes(request.signal)
        if (!request.signal.aborted) {
          setActiveSandboxes(runs)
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
    [row.run_id, row.diagnosis?.id, incidentTitle(row), row.assignee, row.assignment_request?.assignee].some(value => value?.toLocaleLowerCase('fr-FR').includes(term))))

  return <section className="panel inbox" aria-label="Incidents de clôture">
    <div className="inbox-controls">
      <div className="segmented-control inbox-filters" role="group" aria-label="Filtrer les incidents par état">
        {(Object.keys(filters) as InboxFilter[]).map(key => <button type="button" key={key}
          aria-pressed={filter === key} onClick={() => setFilter(key)}>
          {filters[key]} <span>{number.format(items.filter(item => item.filter === key).length)}</span>
        </button>)}
      </div>
      <label className="filter-label inbox-search">Rechercher un incident
        <span className="filter-input filter-search">
          <input type="search" value={query} placeholder="Incident ou responsable…" onChange={event => setQuery(event.target.value)} />
        </span>
      </label>
    </div>
    {liveError && <p className="notice">Le suivi en direct du bac à sable est indisponible. Les incidents enregistrés restent accessibles.</p>}
    {visible.length ? <ul className="inbox-items">{visible.map(({ row, status, action, href, at, filter: group }) =>
      <li key={executionKey(row)} data-rule={row.diagnosis?.id ?? 'UNKNOWN'}>
        <span className="inbox-rule" title={ruleHints[row.diagnosis?.id ?? 'UNKNOWN'] ?? 'Incident'}>
          {row.diagnosis?.id === 'UNKNOWN' || !row.diagnosis ? '?' : row.diagnosis.id}
        </span>
        <div className="inbox-identity">
          <a className="text-link" href={incidentHref(row)}>{incidentTitle(row)}</a>
          <small>{isTestIncident(row) ? <span className="inbox-test">Test</span> : sourceNames[row.source]}
            {at && <> · <time dateTime={at}>{date.format(new Date(at))}</time></>}</small>
          {row.assignee && <span className="incident-owner" title="Personne en charge">{row.assignee}</span>}
          {row.assignment_request && <span className="incident-owner" data-pending="true">
            {row.assignment_request.assignee === user.name ? 'Ta réponse est attendue' : `En attente de ${row.assignment_request.assignee}`}</span>}
        </div>
        <span className={`inbox-status inbox-status-${group}`}>{status}</span>
        <a className="button button-secondary inbox-action" href={href}>{action} <span aria-hidden="true">→</span></a>
      </li>)}</ul> : <p className="empty-copy" role="status">{term ? 'Aucun incident ne correspond à la recherche.' : 'Aucun incident dans cette catégorie.'}</p>}
  </section>
}
