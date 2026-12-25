import { apiFetch, useRights } from './auth'
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import {
  executionsHref, incidentHref, number, recoveryLabels, score, sourceNames, taskNames, type Execution,
} from './airflow'
import { isTestIncident } from './incidentWorkflow'
import './audit-journal.css'

type Actor = 'ml' | 'rule' | 'llm' | 'validator' | 'human'
type Decision = 'alert' | 'ok' | 'proposed' | 'escalated' | 'approved' | 'refused' | 'completed' | 'info' | 'assigned'
type RunRef = { dag_id: string | null; run_id: string; task_id: string | null }
type AuditEvent = {
  id: string; at: string; kind: Actor; decision: Decision; title: string; detail: string
  run: RunRef | null; trace: Record<string, unknown>; test?: boolean
}

const actors: Record<Actor, { label: string; hint: string; icon: ReactNode }> = {
  ml: { label: 'Prédicteur ML', hint: 'XGBoost · score avant Silver', icon: <path d="M3 15l4-5 3 3 5-7 3 4" /> },
  rule: { label: 'Règles', hint: 'Moteur déterministe YAML', icon: <path d="M6 4h9l3 3v13H6zM9 10h6M9 14h6M9 18h3" /> },
  llm: { label: 'Agent LLM', hint: 'Ollama · cas inconnus', icon: <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM18 16l.8 2.2L21 19l-2.2.8L18 22l-.8-2.2L15 19l2.2-.8z" /> },
  validator: { label: 'Validateur', hint: 'Bac à sable et contrôle des totaux', icon: <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6zM9 12l2 2 4-4" /> },
  human: { label: 'Humain', hint: 'Actions, approbations et notes', icon: <path d="M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5" /> },
}
const actorOrder: Actor[] = ['ml', 'rule', 'llm', 'validator', 'human']

const decisions: Record<Decision, string> = {
  alert: 'Alerte', ok: 'Sous le seuil', proposed: 'Correctif proposé', escalated: 'Escaladé',
  approved: 'Approuvé', refused: 'Refusé', completed: 'Terminé', info: 'Note', assigned: 'Prise en charge',
}
const decisionFilters: { id: string; label: string; match: Decision[] }[] = [
  { id: 'all', label: 'Toutes', match: [] },
  { id: 'approved', label: 'Approuvées', match: ['approved', 'completed'] },
  { id: 'refused', label: 'Refusées', match: ['refused'] },
  { id: 'escalated', label: 'Escaladées', match: ['escalated'] },
  { id: 'proposed', label: 'Propositions', match: ['proposed'] },
  { id: 'assigned', label: 'Prises en charge', match: ['assigned'] },
  { id: 'alert', label: 'Alertes ML', match: ['alert'] },
]

const dayFormat = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Casablanca' })
const timeFormat = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Casablanca' })
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' })
const PAGE = 40

const refOf = (row: Execution): RunRef => ({ dag_id: row.dag_id, run_id: row.run_id, task_id: row.task_id })
const finishedAt = (row: Execution) => row.result?.ended_at ?? row.result?.collected_at ?? null

function rowEvents(rows: Execution[]): AuditEvent[] {
  const events = new Map<string, AuditEvent>()
  const add = (event: AuditEvent) => { if (!events.has(event.id)) events.set(event.id, event) }
  for (const row of rows) {
    const test = isTestIncident(row)
    const task = taskNames[row.task_id] ?? row.task_id
    const prediction = row.prediction
    if (prediction?.status === 'scored' && prediction.failure_score !== null) add({
      id: `ml:${row.dag_id}:${row.run_id}`, at: prediction.scored_at, kind: 'ml', test,
      decision: prediction.alert ? 'alert' : 'ok',
      title: prediction.alert ? 'Risque de panne au-dessus du seuil' : 'Risque de panne sous le seuil',
      detail: `Score ${score.format(prediction.failure_score)}${prediction.threshold !== null ? ` · seuil ${score.format(prediction.threshold)}` : ''} · ${task}`,
      run: refOf(row),
      trace: { score: prediction.failure_score, seuil: prediction.threshold, alerte: prediction.alert, causes: prediction.reasons ?? [], action: prediction.proposed_action ?? null, mémoire: prediction.memory ?? null },
    })
    const diagnosis = row.diagnosis
    const at = finishedAt(row)
    if (diagnosis && at) {
      const escalated = diagnosis.id === 'R7' || diagnosis.id === 'UNKNOWN' || (diagnosis.id === 'DUP' && diagnosis.conflicting_ids > 0)
      add({
        id: `rule:${row.dag_id}:${row.run_id}:${row.task_id}`, at, kind: 'rule', test,
        decision: escalated ? 'escalated' : 'proposed',
        title: diagnosis.id === 'UNKNOWN' ? 'Aucune règle applicable · relais à l’agent LLM'
          : diagnosis.id === 'R7' ? 'Règle R7 · reprise automatique interdite' : `Règle ${diagnosis.id} · ${diagnosis.label}`,
        detail: diagnosis.probable_cause,
        run: refOf(row),
        trace: { tâche: task, erreur: row.result?.error?.message ?? null, ...diagnosis },
      })
    }
    if (row.source === 'sandbox' && row.result && at) {
      const validation = row.result.sandbox_validation
      add({
        id: `sandbox:${row.dag_id}:${row.run_id}`, at, kind: 'validator', test,
        decision: validation ? 'approved' : 'refused',
        title: validation ? 'Correctif validé en bac à sable' : 'Correctif refusé en bac à sable',
        detail: validation
          ? validation.repair_kind === 'deduplicate'
            ? `${number.format(validation.removed_rows ?? 0)} copie(s) retirée(s) · ${number.format(validation.validated_rows)} transactions conservées`
            : `${validation.source_column} → ${validation.target_column} · ${number.format(validation.validated_rows)} / ${number.format(validation.input_rows)} lignes`
          : row.result.error?.message ?? 'Les tests du bac à sable ont échoué.',
        run: refOf(row),
        trace: validation ? { ...validation } : { erreur: row.result.error?.message ?? null },
      })
    }
    const recovery = row.recovery
    if (recovery) {
      add({
        id: `approval:${recovery.run_id}`, at: recovery.approved_at, kind: 'human', decision: 'approved',
        title: 'Reprise approuvée', detail: `Par ${recovery.approved_by} · après test ${recovery.sandbox_run_id}`,
        run: { dag_id: null, run_id: recovery.run_id, task_id: null },
        trace: { approuvée_par: recovery.approved_by, bac_à_sable: recovery.sandbox_run_id, sauvegarde: recovery.backup_created },
      })
      if (recovery.status === 'refused' || recovery.status === 'completed' || recovery.status === 'failed') {
        const ends = rows.filter(item => item.run_id === recovery.run_id).map(finishedAt).filter((value): value is string => !!value)
        add({
          id: `recovery:${recovery.run_id}`, at: ends.sort().at(-1) ?? recovery.approved_at, kind: 'validator',
          decision: recovery.status === 'completed' ? 'completed' : 'refused',
          title: recovery.status === 'refused' ? 'Reprise bloquée par le contrôle des totaux' : recoveryLabels[recovery.status],
          detail: recovery.status === 'refused' ? 'Les totaux ne concordent pas : aucune relance possible.'
            : recovery.status === 'completed' ? 'Sauvegarde vérifiée, tâches relancées et rapports Gold publiés.'
            : 'La reprise ciblée a échoué.',
          run: { dag_id: null, run_id: recovery.run_id, task_id: null },
          trace: { statut: recovery.status, sauvegarde: recovery.backup_created },
        })
      }
    }
  }
  return [...events.values()]
}

function Icon({ actor }: { actor: Actor }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">{actors[actor].icon}</svg>
}

function download(events: AuditEvent[]) {
  const lines = events.map(event => JSON.stringify(event)).join('\n')
  const url = URL.createObjectURL(new Blob([lines], { type: 'application/x-ndjson' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `reflow-journal-audit-${new Date().toISOString().slice(0, 10)}.jsonl`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function AuditJournal({ rows }: { rows: Execution[] }) {
  const { administer } = useRights()
  const [extra, setExtra] = useState<AuditEvent[]>([])
  const [extraError, setExtraError] = useState(false)
  const [actor, setActor] = useState<Actor | 'all'>('all')
  const [decision, setDecision] = useState('all')
  const [query, setQuery] = useState('')
  const [hideTests, setHideTests] = useState(false)
  const [visible, setVisible] = useState(PAGE)
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => {
    const request = new AbortController()
    apiFetch('/api/audit', { signal: request.signal })
      .then(response => { if (!response.ok) throw new Error(); return response.json() as Promise<{ events: AuditEvent[] }> })
      .then(data => setExtra(data.events))
      .catch(() => { if (!request.signal.aborted) setExtraError(true) })
    return () => request.abort()
  }, [])

  const all = useMemo(() => [...rowEvents(rows), ...extra]
    .filter(event => !Number.isNaN(Date.parse(event.at)))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)), [rows, extra])

  const rowFor = (run: RunRef | null) => run && rows.find(row => row.run_id === run.run_id &&
    (!run.task_id || row.task_id === run.task_id) && (!run.dag_id || row.dag_id === run.dag_id))
  const hrefFor = (event: AuditEvent) => {
    const row = rowFor(event.run)
    if (!row || administer) return null // L'admin lit le journal, sans ouvrir les dossiers.
    return row.diagnosis ? incidentHref(row) : executionsHref({ row })
  }

  const scoped = all.filter(event => !hideTests || !event.test)
  const match = decisionFilters.find(item => item.id === decision)?.match ?? []
  const needle = query.trim().toLowerCase()
  const filtered = scoped.filter(event => (actor === 'all' || event.kind === actor) &&
    (!match.length || match.includes(event.decision)) &&
    (!needle || `${event.title} ${event.detail} ${event.run?.run_id ?? ''} ${actors[event.kind].label}`.toLowerCase().includes(needle)))

  const counts = Object.fromEntries(actorOrder.map(kind => [kind, scoped.filter(event => event.kind === kind).length])) as Record<Actor, number>
  const diagnoses = scoped.filter(event => event.kind === 'rule')
  const llmRuns = new Set(scoped.filter(event => event.kind === 'llm').map(event => event.run?.run_id))
  const linked = diagnoses.filter(event => !event.title.startsWith('Aucune règle') || llmRuns.has(event.run?.run_id)).length
  const auditability = diagnoses.length ? Math.round(linked / diagnoses.length * 100) : 100
  const escalations = scoped.filter(event => event.decision === 'escalated').length
  const blocked = scoped.filter(event => event.id.startsWith('recovery:') && event.decision === 'refused').length
  const approvals = scoped.filter(event => event.kind === 'human' && event.decision === 'approved').length

  const groups: { day: string; label: string; events: AuditEvent[] }[] = []
  for (const event of filtered.slice(0, visible)) {
    const day = dayKey.format(new Date(event.at))
    const group = groups.at(-1)
    if (group?.day === day) group.events.push(event)
    else groups.push({ day, label: dayFormat.format(new Date(event.at)), events: [event] })
  }

  return <div className="audit">
    <section className="audit-ledger panel" aria-label="Synthèse du journal">
      <div className="audit-score">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle className="audit-ring-track" cx="60" cy="60" r="50" />
          <circle className="audit-ring" cx="60" cy="60" r="50" pathLength={100}
            style={{ '--value': auditability } as CSSProperties} />
        </svg>
        <div><strong>{auditability}<small>%</small></strong><span>diagnostics traçables</span></div>
      </div>
      <div className="audit-ledger-main">
        <p className="audit-kicker">Garde-fou n°5 · chaque décision est journalisée</p>
        <h2><strong>{number.format(scoped.length)}</strong> décisions tracées, de la prévision à la reprise</h2>
        <div className="audit-split" role="img" aria-label={actorOrder.map(kind => `${actors[kind].label} ${counts[kind]}`).join(', ')}>
          {actorOrder.map(kind => counts[kind] > 0 && <span key={kind} data-actor={kind}
            style={{ flexGrow: counts[kind] } as CSSProperties} title={`${actors[kind].label} · ${counts[kind]}`} />)}
        </div>
        <ul className="audit-split-legend">
          {actorOrder.map(kind => <li key={kind} data-actor={kind}><i aria-hidden="true" />{actors[kind].label}<b>{counts[kind]}</b></li>)}
        </ul>
      </div>
      <dl className="audit-guards">
        <div><dt>Escalades vers un humain</dt><dd>{escalations}</dd></div>
        <div data-tone="alert"><dt>Reprises bloquées (R7)</dt><dd>{blocked}</dd></div>
        <div data-tone="ok"><dt>Approbations humaines</dt><dd>{approvals}</dd></div>
      </dl>
    </section>

    <section className="audit-controls panel" aria-label="Filtres du journal">
      <div className="audit-actors" role="group" aria-label="Source de la décision">
        <button type="button" aria-pressed={actor === 'all'} onClick={() => { setActor('all'); setVisible(PAGE) }}>
          Toutes les sources <b>{scoped.length}</b>
        </button>
        {actorOrder.map(kind => <button key={kind} type="button" data-actor={kind} aria-pressed={actor === kind}
          onClick={() => { setActor(kind); setVisible(PAGE) }} title={actors[kind].hint}>
          <Icon actor={kind} />{actors[kind].label} <b>{counts[kind]}</b>
        </button>)}
      </div>
      <div className="audit-row">
        <div className="audit-decisions" role="group" aria-label="Décision">
          {decisionFilters.map(item => <button key={item.id} type="button" aria-pressed={decision === item.id}
            onClick={() => { setDecision(item.id); setVisible(PAGE) }}>{item.label}</button>)}
        </div>
        <div className="audit-tools">
          <label className="audit-search">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6" /><path d="M20 20l-4.5-4.5" /></svg>
            <span className="sr-only">Rechercher dans le journal</span>
            <input type="search" placeholder="Run, règle, tâche…" value={query}
              onChange={event => { setQuery(event.target.value); setVisible(PAGE) }} />
          </label>
          <label className="audit-switch">
            <input type="checkbox" checked={hideTests} onChange={event => setHideTests(event.target.checked)} />
            <span aria-hidden="true" />Masquer les tests
          </label>
          <button type="button" className="button button-secondary" onClick={() => download(filtered)} disabled={!filtered.length}>
            Exporter <span className="audit-ext">.jsonl</span>
          </button>
        </div>
      </div>
    </section>

    {extraError && <p className="notice" role="status">Les analyses LLM et les notes n’ont pas pu être chargées : seules les décisions des exécutions Airflow sont affichées.</p>}

    {filtered.length === 0 ? <section className="panel audit-empty">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h9l3 3v13H6zM9 10h6M9 14h4" /></svg>
      <h3>Aucune décision ne correspond</h3>
      <p>{actor === 'llm' && !counts.llm
        ? 'L’agent LLM n’a encore analysé aucun incident inconnu. Lance une analyse depuis un dossier d’incident.'
        : 'Modifie les filtres ou la recherche pour retrouver une décision.'}</p>
    </section> : <ol className="audit-days">
      {groups.map(group => <li key={group.day} className="audit-day">
        <h3 className="audit-day-label"><span>{group.label}</span><small>{plural(group.events.length)}</small></h3>
        <ol className="audit-feed">
          {group.events.map((event, index) => {
            const href = hrefFor(event)
            const row = rowFor(event.run)
            const expanded = open === event.id
            return <li key={event.id} className="audit-entry" data-actor={event.kind} data-decision={event.decision}
              style={{ '--i': Math.min(index, 12) } as CSSProperties}>
              <time dateTime={event.at}>{timeFormat.format(new Date(event.at))}</time>
              <span className="audit-node"><Icon actor={event.kind} /></span>
              <article className="audit-card">
                <header>
                  <span className="audit-actor">{actors[event.kind].label}</span>
                  <span className="audit-decision">{decisions[event.decision]}</span>
                  {event.test && <span className="audit-test">Test</span>}
                </header>
                <h4>{event.title}</h4>
                {event.detail && <p>{event.detail}</p>}
                <footer>
                  {event.run && <code title={event.run.run_id}>{row ? `${sourceNames[row.source]} · ` : ''}{event.run.run_id}</code>}
                  <div>
                    <button type="button" className="audit-trace-toggle" aria-expanded={expanded}
                      onClick={() => setOpen(expanded ? null : event.id)}>
                      {expanded ? 'Masquer la trace' : 'Voir la trace'}
                    </button>
                    {href && <a className="text-link" href={href}>Ouvrir <span aria-hidden="true">→</span></a>}
                  </div>
                </footer>
                {expanded && <dl className="audit-trace">
                  {Object.entries(event.trace).map(([key, value]) => <div key={key}>
                    <dt>{key.replaceAll('_', ' ')}</dt>
                    <dd>{value !== null && typeof value === 'object'
                      ? <pre>{JSON.stringify(value, null, 2)}</pre>
                      : <code>{value === null || value === undefined ? '—' : String(value)}</code>}</dd>
                  </div>)}
                </dl>}
              </article>
            </li>
          })}
        </ol>
      </li>)}
    </ol>}

    {filtered.length > visible && <button type="button" className="button button-secondary audit-more"
      onClick={() => setVisible(value => value + PAGE)}>
      Afficher {Math.min(PAGE, filtered.length - visible)} décisions de plus
    </button>}
  </div>
}

function plural(count: number) {
  return `${count} ${count > 1 ? 'décisions' : 'décision'}`
}
