import { useRights, useUser } from './auth'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  type Diagnosis, type Execution, type Source, type StatusFilter,
  amount, approvalCandidates, date, decisionLabel, executionKey, executionStatus, executionsHref,
  gapDate, gapDetails,
  isCompletedRecovery, number, recordedAt, recoveryLabels, scenarioNames, score, sourceNames, taskNames,
  airflowPost, incidentHref, operationHref, operationKind, sandboxOrigin,
} from './airflow'
import RiskReasons from './RiskReasons'
import SandboxLaunch from './SandboxLaunch'

const statuses: Record<StatusFilter, string> = {
  failed: 'Échecs', success: 'Réussites', approval: 'À approuver', refused: 'Reprises refusées', completed: 'Reprises terminées',
}
const pageSize = 9

function RunBadge({ row }: { row: Execution }) {
  const status = executionStatus(row)
  return <span className={`badge ${status.tone}`}>{status.label}</span>
}

function IncidentDiagnosis({ row, diagnosis }: { row: Execution; diagnosis: Diagnosis }) {
  return <section className="detail-section" aria-labelledby="diagnosis-heading">
    <h3 id="diagnosis-heading">{diagnosis.id} · {diagnosis.label}</h3>
    <p>{diagnosis.probable_cause}</p>
    {diagnosis.id === 'R1' ? <dl className="data-points">
      <div><dt>Colonnes manquantes</dt><dd>{diagnosis.missing_columns.join(', ')}</dd></div>
      <div><dt>Colonnes attendues</dt><dd>{diagnosis.expected_columns.join(', ')}</dd></div>
      <div><dt>Colonnes observées</dt><dd>{diagnosis.observed_columns.join(', ') || 'Aucune'}</dd></div>
    </dl> : diagnosis.id === 'R7' && <>
      <p className="diagnosis-line">Jours non réconciliés · <strong>{number.format(diagnosis.non_reconciled)} sur {number.format(diagnosis.days)}</strong></p>
      {diagnosis.examples.map(item => <div className="difference-card" key={item.date ?? ''}>
        <time dateTime={item.date ?? undefined}>{gapDate(item)}</time>
        <dl>
          <div><dt>Constat</dt><dd>{gapDetails(item).detail}</dd></div>
          <div className="rose"><dt>Écart</dt><dd>{amount.format(gapDetails(item).value)}</dd></div>
        </dl>
      </div>)}
      <p className="diagnosis-line"><strong>Revue humaine requise</strong></p>
    </>}
    <dl className="data-points decision-notes">
      <div><dt>Action proposée</dt><dd>{diagnosis.proposed_action}</dd></div>
      <div><dt>Validation</dt><dd>{diagnosis.validation}</dd></div>
    </dl>
    {diagnosis.id === 'R1' && !!diagnosis.amount_candidates?.length &&
      <SandboxLaunch sourceRunId={row.run_id} candidates={diagnosis.amount_candidates}
        suggestions={diagnosis.suggested_amount_columns ?? []} />}
  </section>
}

export function RecoveryApproval({ row, onRefresh, onSubmitted }: {
  row: Execution; onRefresh: () => void; onSubmitted?: (runId: string) => void
}) {
  const user = useUser()
  const { approve } = useRights()
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const recovery = row.recovery
  const canSubmit = !recovery || (recovery.sandbox_run_id === row.run_id && recovery.status === 'approved')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError('')
    setFeedback('')
    try {
      const { run_id } = await airflowPost('recoveries', {
        sandbox_run_id: row.run_id, confirmed: true,
      })
      setFeedback('Demande envoyée à Airflow.')
      if (onSubmitted) onSubmitted(run_id)
      else window.location.hash = operationHref('recovery', run_id)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'La demande de reprise a échoué.')
    } finally {
      setPending(false)
      onRefresh()
    }
  }

  return <div className="recovery-box">
    <h4>Approbation de la reprise</h4>
    {recovery && <div className="recovery-state">
      <strong>{recoveryLabels[recovery.status]}</strong>
      <p>Approuvée par {recovery.approved_by} · {date.format(new Date(recovery.approved_at))}</p>
      {recovery.backup_created && <p>Copie Delta de Bronze vérifiée</p>}
      {recovery.status !== 'approved' &&
        <a className="text-link" href={operationHref('recovery', recovery.run_id)}>
          Suivre la reprise dans ReFlow <span aria-hidden="true">→</span>
        </a>}
    </div>}
    {row.launched_by && <p className="role-note">Test lancé par {row.launched_by}.</p>}
    {canSubmit && !approve && <p className="role-note">Une personne responsable doit approuver la reprise.</p>}
    {canSubmit && approve && row.launched_by === user.name &&
      <p className="role-note">Tu as lancé ce test. Une autre personne responsable doit approuver la reprise.</p>}
    {canSubmit && approve && !!row.launched_by && row.launched_by !== user.name && <form className="recovery-form" onSubmit={submit}>
      {!recovery && <p className="role-note">La reprise sera approuvée au nom de {user.name}.</p>}
      <button className="button button-primary" disabled={pending || !!feedback}>
        {pending ? 'Envoi en cours…' : recovery ? 'Réessayer l’envoi vers Airflow' : 'Approuver et relancer Silver'}
      </button>
    </form>}
    {feedback && <p role="status">{feedback}</p>}
    {error && <p className="notice-error" role="alert">{error}</p>}
  </div>
}

function PredictionDetails({ row }: { row: Execution }) {
  const { prediction, result } = row
  if (!prediction) return null
  const hasScore = prediction.status === 'scored' && prediction.failure_score !== null
  const observed = !hasScore || prediction.alert === null || !result ? null :
    prediction.alert ? (result.status === 'failed' ? 'Panne détectée' : 'Fausse alerte') :
      result.status === 'failed' ? 'Panne manquée' : null
  return <section className="detail-section" aria-labelledby="prediction-heading">
    <h3 id="prediction-heading">Prévision avant la tâche</h3>
    {hasScore ? <div className="prediction-result">
      <strong>{score.format(prediction.failure_score!)}</strong>
      <div><p>{decisionLabel(prediction.alert)}{prediction.threshold !== null && ` · seuil ${score.format(prediction.threshold)}`}</p>
        <small>{date.format(new Date(prediction.scored_at))}</small>
      </div>
    </div> : <p>Score indisponible pour cette tâche.</p>}
    <RiskReasons prediction={prediction} />
    {observed && <p className="prediction-outcome">{observed}</p>}
  </section>
}

function ExecutionDetail({ row, rows, onRefresh }: { row: Execution; rows: Execution[]; onRefresh: () => void }) {
  const [copyStatus, setCopyStatus] = useState('')
  const sandbox = row.result?.sandbox_validation
  const sourceRun = sandboxOrigin(row)
  const origin = sourceRun ? rows.find(entry => entry.source === 'pipeline' && entry.run_id === sourceRun &&
    entry.task_id === 'silver_clean') : undefined
  const incident = row.diagnosis ? row : origin?.diagnosis ? origin : undefined
  const timestamp = recordedAt(row)
  const scenario = row.validation_scenario && scenarioNames[row.validation_scenario]
  const kind = operationKind(row.source)

  async function copyRunId() {
    try {
      await navigator.clipboard.writeText(row.run_id)
      setCopyStatus('Identifiant copié.')
    } catch {
      setCopyStatus('Sélectionne le texte pour copier l’identifiant.')
    }
  }

  return <>
    <header className="detail-head">
      <div className="detail-context"><span>{sourceNames[row.source]}</span>
        {timestamp && <time dateTime={timestamp}>{date.format(new Date(timestamp))}</time>}
      </div>
      <h2 id="execution-title" tabIndex={-1}>{taskNames[row.task_id] ?? row.task_id}</h2>
      <div className="detail-actions">
        <RunBadge row={row} />
        {incident && <a className="text-link" href={incidentHref(incident)}>Voir le dossier d’incident →</a>}
        {kind && <a className="text-link" href={operationHref(kind, row.run_id)}>Suivre le run dans ReFlow →</a>}
        {row.result?.log_url && <a className="text-link" href={row.result.log_url}
          target="_blank" rel="noreferrer">Voir les logs <span aria-hidden="true">↗</span></a>}
      </div>
      <div className="run-identity">
        {scenario && <small>{scenario}</small>}
        <code>{row.run_id}</code>
        <button className="text-link" onClick={() => void copyRunId()}>Copier l’identifiant</button>
        {copyStatus && <small role="status">{copyStatus}</small>}
      </div>
    </header>
    {row.result?.error && !row.diagnosis && <p className="task-error">{row.result.error.message}</p>}
    <PredictionDetails row={row} />
    {row.diagnosis && <IncidentDiagnosis row={row} diagnosis={row.diagnosis} />}
    {sandbox && <section className="detail-section" aria-labelledby="sandbox-heading">
      <h3 id="sandbox-heading">Résultat des contrôles Silver</h3>
      {sandbox.repair_kind === 'deduplicate' ? <p>{number.format(sandbox.removed_rows ?? 0)} copie(s) exacte(s) retirée(s).</p> :
        <div className="sandbox-rename"><code>{sandbox.source_column}</code><span aria-label="vers">→</span><code>{sandbox.target_column}</code></div>}
      <dl className="data-points">
        <div><dt>Lignes Silver validées</dt><dd>{number.format(sandbox.validated_rows)} sur {number.format(sandbox.input_rows)}</dd></div>
        <div><dt>Contrôles qualité</dt><dd>{sandbox.duplicates} doublon · {sandbox.critical_nulls} valeur critique manquante</dd></div>
        <div><dt>Version Delta Bronze</dt><dd>{sandbox.bronze_version}</dd></div>
        <div><dt>Incident d’origine</dt><dd>{origin ?
          <a className="text-link" href={executionsHref({ row: origin })}>{sandbox.source_run_id}</a> :
          <code>{sandbox.source_run_id}</code>}</dd></div>
      </dl>
      <RecoveryApproval row={row} onRefresh={onRefresh} />
    </section>}
  </>
}

export default function AirflowExecutions({ rows, filters, onRefresh }: {
  rows: Execution[]; filters: URLSearchParams; onRefresh: () => void
}) {
  const requestedSource = filters.get('source') ?? ''
  const requestedStatus = filters.get('status') ?? ''
  const [source, setSource] = useState<Source | 'tracked'>(Object.hasOwn(sourceNames, requestedSource)
    ? requestedSource as Source : 'tracked')
  const [status, setStatus] = useState<StatusFilter | ''>(Object.hasOwn(statuses, requestedStatus)
    ? requestedStatus as StatusFilter : '')
  const [query, setQuery] = useState(filters.get('q') ?? '')
  const [initialSelection] = useState(filters.get('execution'))
  const [selection, setSelection] = useState(initialSelection)
  const [page, setPage] = useState<number | null>(null)
  const inspector = useRef<HTMLElement>(null)
  const resultsHeading = useRef<HTMLHeadingElement>(null)
  const pendingApprovals = status === 'approval' ? new Set(approvalCandidates(rows).map(executionKey)) : null
  const term = query.trim().toLocaleLowerCase('fr-FR')
  const visible = rows.filter(row => {
    if (source === 'tracked' ? row.source === 'demo' : row.source !== source) return false
    if (pendingApprovals && !pendingApprovals.has(executionKey(row))) return false
    if ((status === 'failed' || status === 'success') && row.result?.status !== status) return false
    if (status === 'refused' && row.diagnosis?.id !== 'R7') return false
    if (status === 'completed' && !isCompletedRecovery(row)) return false
    return !term || [row.run_id, row.task_id, taskNames[row.task_id], row.diagnosis?.id, row.diagnosis?.label]
      .some(item => item?.toLocaleLowerCase('fr-FR').includes(term))
  })
  const index = visible.findIndex(row => executionKey(row) === selection)
  const pageCount = Math.ceil(visible.length / pageSize)
  const currentPage = Math.min(page ?? Math.max(0, Math.floor(index / pageSize)), Math.max(0, pageCount - 1))
  const first = currentPage * pageSize
  const currentRows = visible.slice(first, first + pageSize)
  const selectedRow = rows.find(row => executionKey(row) === selection) ?? currentRows[0]

  useEffect(() => {
    if (initialSelection && window.matchMedia('(max-width: 860px)').matches) {
      inspector.current?.scrollIntoView({ block: 'start' })
    }
  }, [initialSelection])

  function resetPage() {
    setSelection(null)
    setPage(0)
  }

  function open(row: Execution) {
    setSelection(executionKey(row))
    setPage(currentPage)
    if (window.matchMedia('(max-width: 860px)').matches) {
      requestAnimationFrame(() => {
        inspector.current?.scrollIntoView({ block: 'start' })
        inspector.current?.querySelector('h2')?.focus({ preventScroll: true })
      })
    }
  }

  return <div className="executions">
    <div className="panel filter-bar" role="group" aria-label="Filtres des exécutions">
      <label className="filter-label run-search">Rechercher une exécution
        <span className="filter-input filter-search">
          <input type="search" value={query} placeholder="Identifiant, tâche ou règle…"
            onChange={event => { setQuery(event.target.value); resetPage() }} />
        </span>
      </label>
      <label className="filter-label">Source
        <span className="filter-input filter-select">
          <select value={source} onChange={event => { setSource(event.target.value as Source | 'tracked'); resetPage() }}>
            <option value="tracked">Suivi de clôture</option>
            {Object.entries(sourceNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </span>
      </label>
      <label className="filter-label">Résultat
        <span className="filter-input filter-select">
          <select value={status} onChange={event => { setStatus(event.target.value as StatusFilter | ''); resetPage() }}>
            <option value="">Tous les résultats</option>
            {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </span>
      </label>
      <button className="button button-secondary filter-reset" type="button" disabled={source === 'tracked' && !status && !query}
        onClick={() => { setSource('tracked'); setStatus(''); setQuery(''); resetPage() }}>
        <span aria-hidden="true">↺</span> Réinitialiser
      </button>
    </div>
    <div className="execution-workspace">
      <section className="panel results-panel" aria-labelledby="results-title">
        <header className="section-heading"><h2 id="results-title" tabIndex={-1} ref={resultsHeading}>Exécutions enregistrées</h2>
          <span className="result-count" aria-live="polite">{number.format(visible.length)}</span>
        </header>
        {currentRows.length ? <ul className="results-list">{currentRows.map(row => {
          const key = executionKey(row)
          const timestamp = recordedAt(row)
          const selected = selectedRow && executionKey(selectedRow) === key
          return <li key={key}>
            <button className="result-item" onClick={() => open(row)} aria-pressed={selected} aria-controls="execution-inspector">
              <span className="result-source">{sourceNames[row.source]}{timestamp && ` · ${date.format(new Date(timestamp))}`}</span>
              <span className="result-title"><strong>{taskNames[row.task_id] ?? row.task_id}</strong><RunBadge row={row} /></span>
              <code title={row.run_id}>{row.run_id}</code>
              {row.recovery && <small>{recoveryLabels[row.recovery.status]}</small>}
            </button>
          </li>
        })}</ul> : <p className="empty-copy">Aucune exécution pour ces filtres.</p>}
        {pageCount > 1 && <div className="pagination">
          <button className="button button-secondary" disabled={currentPage === 0} onClick={() => { setPage(currentPage - 1); setSelection(null) }}>Précédent</button>
          <span>{first + 1}–{Math.min(first + pageSize, visible.length)} sur {visible.length}</span>
          <button className="button button-secondary" disabled={currentPage >= pageCount - 1} onClick={() => { setPage(currentPage + 1); setSelection(null) }}>Suivant</button>
        </div>}
      </section>
      {selectedRow && <aside id="execution-inspector" className="panel execution-inspector" ref={inspector}
        aria-labelledby="execution-title">
        <button className="text-link back-to-results" onClick={() => resultsHeading.current?.focus()}>← Retour aux exécutions</button>
        <ExecutionDetail key={executionKey(selectedRow)} row={selectedRow} rows={rows} onRefresh={() => {
          setSelection(executionKey(selectedRow))
          onRefresh()
        }} />
      </aside>}
    </div>
  </div>
}
