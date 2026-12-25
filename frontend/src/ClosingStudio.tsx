import { apiFetch, useRights } from './auth'
import { useEffect, useRef, useState } from 'react'
import { RecoveryApproval } from './AirflowExecutions'
import SandboxLaunch from './SandboxLaunch'
import MemoryForecast from './MemoryForecast'
import RiskReasons from './RiskReasons'
import {
  airflowPost, amount, date, executionsHref, gapDate, gapDetails, incidentHref, number, operationHref, operationKind, sandboxOrigin, scenarioNames,
  sourceNames, taskNames,
  type Execution, type RunKind,
} from './airflow'
import './closing-studio.css'

const scenarios = {
  gold_balanced: { mark: '=', title: 'Clôture équilibrée', description: 'Vérifier le chemin complet jusqu’à la notification et aux rapports Gold.' },
  missing_amount: { mark: '↻', title: 'Incident de schéma', description: 'Diagnostiquer R1, tester le correctif en bac à sable et approuver la reprise.' },
  gold_mismatch: { mark: '≠', title: 'Écart de réconciliation', description: 'Vérifier que R7 bloque la clôture avant toute publication.' },
  memory_pressure: { mark: '!', title: 'Pression mémoire simulée', description: 'Observer le score avant Silver et mesurer le temps entre l’alerte et l’échec simulé.' },
  memory_safe: { mark: '✓', title: 'Budget mémoire suffisant', description: 'Relancer le même volume avec un budget simulé plus élevé.' },
}
type Scenario = keyof typeof scenarios
const titles = { closing: 'Clôture bancaire', sandbox: 'Validation en bac à sable', recovery: 'Reprise après approbation' }
const reports = {
  reconciliation_check: 'Réconciliation quotidienne',
  daily_account_summary: 'Synthèse des comptes',
  daily_merchant_summary: 'Synthèse des marchands',
}
const stateLabels: Record<string, string> = {
  queued: 'En file', running: 'En cours', success: 'Réussi', failed: 'Échec',
  scheduled: 'Planifié', up_for_retry: 'Nouvel essai prévu', upstream_failed: 'Bloqué',
  skipped: 'Ignoré', deferred: 'En attente',
}
const taskOrder = [
  'validate_schema_repair', 'prepare_recovery', 'extract_transactions', 'bronze_ingest',
  'predict_silver_failure', 'silver_clean', 'quality_check_transactions', 'continue_to_gold',
  'gold_daily_account_summary', 'gold_daily_merchant_summary', 'gold_reconciliation_check',
  'check_recovery_allowed', 'lineage_update', 'report_export', 'notify_completion',
]
type Operation = {
  state: string
  scenario: keyof typeof scenarioNames | null
  source_run_id: string | null
  tasks: { id: string; state: string | null }[]
  reports: (keyof typeof reports)[]
  reconciliation: { days: number; non_reconciled: number; rejected?: number } | null
}
type CsvPreview = { columns: string[]; rows: number; amount_columns: string[]; amount_ready: boolean }
const maxCsvBytes = 5 * 1024 * 1024

function ImportPanel() {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<CsvPreview | null>(null)
  const [checking, setChecking] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)
  const requestId = useRef<string>(null)

  function selectFiles(files: File[]) {
    const selected = files[0]
    let message = ''
    if (files.length > 1) message = 'Dépose un seul fichier à la fois.'
    else if (selected && !selected.name.toLowerCase().endsWith('.csv') && selected.type !== 'text/csv') {
      message = 'Choisis un fichier au format CSV.'
    } else if (selected && selected.size > maxCsvBytes) {
      message = 'Le fichier CSV dépasse la limite de 5 Mio.'
    }
    requestId.current = null
    setPreview(null)
    setError(message)
    setFile(message ? null : selected ?? null)
    setChecking(Boolean(selected && !message))
  }

  useEffect(() => {
    if (!file) return
    const request = new AbortController()
    async function inspect(file: File) {
      try {
        const response = await apiFetch('/api/airflow/closings/import/preview', {
          method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: file, signal: request.signal,
        })
        const result = await response.json()
        if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'Impossible de vérifier le fichier.')
        if (!request.signal.aborted) setPreview(result)
      } catch (failure) {
        if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : 'Impossible de vérifier le fichier.')
      } finally {
        if (!request.signal.aborted) setChecking(false)
      }
    }
    void inspect(file)
    return () => request.abort()
  }, [file])

  async function launch() {
    if (!file || !preview || pending) return
    requestId.current ??= crypto.randomUUID()
    setPending(true)
    setError('')
    try {
      const response = await apiFetch(`/api/airflow/closings/import/${requestId.current}`, {
        method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: file,
      })
      const result = await response.json()
      if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'Le lancement a échoué.')
      window.location.hash = operationHref('closing', result.run_id)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Impossible de lancer la clôture.')
    } finally {
      setPending(false)
    }
  }

  return <section className="panel studio-panel studio-import" aria-labelledby="import-title">
    <header className="import-header">
      <div><h2 id="import-title">Vérifier le fichier avant la clôture</h2>
        <p>Contrôle la structure du fichier avant d’envoyer les transactions à Airflow.</p></div>
      <span className="import-format">CSV UTF-8 · 5 Mio max.</span>
    </header>
    <form className="import-form" onSubmit={event => { event.preventDefault(); void launch() }}>
      <div className="import-drop" data-dragging={dragging} aria-busy={pending}
        onDragEnter={event => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          if (!pending) {
            dragDepth.current += 1
            setDragging(true)
          }
        }}
        onDragOver={event => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          event.dataTransfer.dropEffect = pending ? 'none' : 'copy'
        }}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (!dragDepth.current) setDragging(false)
        }}
        onDrop={event => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          dragDepth.current = 0
          setDragging(false)
          if (!pending) selectFiles(Array.from(event.dataTransfer.files))
        }}>
        <div className="import-drop-copy">
          <span className="import-drop-icon" aria-hidden="true">↑</span>
          <div><strong>{dragging ? 'Relâche pour vérifier le fichier' : 'Glisse ton fichier CSV ici'}</strong>
            <p id="csv-format-hint">Sépare les colonnes par des virgules.</p></div>
        </div>
        <button type="button" className="button import-picker" aria-describedby="csv-format-hint" disabled={pending}
          onClick={() => fileInput.current?.click()}>{file ? 'Choisir un autre fichier' : 'Parcourir les fichiers'}</button>
        <input ref={fileInput} type="file" accept=".csv,text/csv" hidden disabled={pending}
          onChange={event => {
            if (event.currentTarget.files?.length) selectFiles(Array.from(event.currentTarget.files))
            event.currentTarget.value = ''
          }} />
      </div>
      {file && <div className="import-selection">
        <div><strong>{file.name}</strong><small>{file.size < 1024
          ? `${number.format(file.size)} octets` : `${number.format(Math.ceil(file.size / 1024))} Kio`}</small></div>
        <button className="text-link" type="button" disabled={pending} onClick={() => selectFiles([])}>Retirer le fichier</button>
      </div>}
      {checking && <p className="import-status" role="status"><span aria-hidden="true" />Vérification du fichier…</p>}
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {preview && <div className="csv-preview" role="status">
        <div className="csv-preview-meta"><strong>Structure CSV vérifiée</strong>
          <span>{number.format(preview.rows)} transactions · {number.format(preview.columns.length)} colonnes</span></div>
        <p>{preview.amount_ready ? <>La colonne des montants <code>amount</code> est présente.</>
          : preview.amount_columns.length ? <>Colonne des montants à confirmer pendant la clôture{' '}
            {preview.amount_columns.map(column => <code key={column}>{column}</code>)}</>
          : 'La colonne des montants reste à identifier pendant la clôture.'}</p>
        <details><summary>Colonnes détectées</summary>
          <ul>{preview.columns.map(column => <li key={column}><code>{column}</code></li>)}</ul>
        </details>
      </div>}
      <div className="import-submit">
        <button className="button button-primary import-launch" disabled={!preview || checking || pending}>
          {pending ? 'Lancement…' : <>Lancer la clôture <span aria-hidden="true">→</span></>}
        </button>
      </div>
    </form>
  </section>
}

function LaunchPanel({ rows, initialScenario, initialMode }: {
  rows: Execution[]; initialScenario: Scenario; initialMode: 'import' | 'demo'
}) {
  const { operate } = useRights()
  const [mode, setMode] = useState(initialMode)
  const [selected, setSelected] = useState<Scenario>(initialScenario)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const requestId = useRef<string>(null)
  const seen = new Set<string>()
  const recent = rows.filter(row => {
    if (!operationKind(row.source) || seen.has(row.run_id)) return false
    seen.add(row.run_id)
    return true
  }).slice(0, 5)

  async function launch() {
    requestId.current ??= crypto.randomUUID()
    setPending(true)
    setError('')
    try {
      const { run_id } = await airflowPost('closings', { request_id: requestId.current, scenario: selected })
      window.location.hash = operationHref('closing', run_id)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Impossible de lancer la clôture.')
    } finally {
      setPending(false)
    }
  }

  return <>
    <section className="studio-hero">
      <div><h1>Atelier de clôture</h1>
        <p>De l’import des transactions à la vérification des rapports.</p>
      </div>
      <ol className="studio-route" aria-label="Parcours de clôture">
        <li>Réception</li><li>Contrôles</li><li>Rapports</li>
      </ol>
    </section>
    {!operate && <p className="notice">Ton rôle permet de suivre les clôtures. Un opérateur ou un responsable peut en lancer une.</p>}
    {operate && <><div className="segmented-control studio-modes" role="group" aria-label="Choisir un parcours">
      <button type="button" aria-pressed={mode === 'import'} onClick={() => setMode('import')}>Importer un CSV</button>
      <button type="button" aria-pressed={mode === 'demo'} onClick={() => setMode('demo')}>Essayer une démonstration</button>
    </div>
    <div hidden={mode !== 'import'}><ImportPanel /></div>
    <div className="studio-demo" hidden={mode !== 'demo'}>
    <fieldset className="studio-scenarios" disabled={pending}>
      <legend>Choisir un scénario</legend>
      {(Object.keys(scenarios) as Scenario[]).map(key => <label key={key} className="studio-option">
        <input type="radio" name="scenario" checked={selected === key} onChange={() => {
          requestId.current = null
          setSelected(key)
          setError('')
        }} />
        <span className={`studio-mark studio-mark-${key}`} aria-hidden="true">{scenarios[key].mark}</span>
        <strong>{scenarios[key].title}</strong>
        <span>{scenarios[key].description}</span>
      </label>)}
    </fieldset>
    <div className="studio-launch">
      <p>Les données et les rapports de test sont isolés par exécution.</p>
      <button className="button button-primary" onClick={() => void launch()} disabled={pending}>
        {pending ? 'Lancement…' : 'Lancer le scénario →'}
      </button>
    </div>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    </div></>}
    {recent.length > 0 && <section className="panel studio-recent">
      <h2>Reprendre le suivi</h2>
      <ul>{recent.map(row => {
        const runRows = rows.filter(item => item.run_id === row.run_id)
        const state = runRows.some(item => item.result?.status === 'failed') ? 'failed'
          : runRows.some(item => item.result?.status === 'success') ? 'success' : 'waiting'
        const at = runRows.map(item => item.result?.ended_at ?? item.result?.collected_at).filter(Boolean).sort().at(-1)
        return <li key={row.run_id}>
          <a href={operationHref(operationKind(row.source)!, row.run_id)} data-state={state}>
            <span className="studio-recent-kind" data-kind={operationKind(row.source)}>{sourceNames[row.source]}</span>
            <span className="studio-recent-title">
              <strong>{row.validation_scenario ? scenarioNames[row.validation_scenario] : titles[operationKind(row.source)!]}</strong>
              <code title={row.run_id}>{row.run_id}</code>
            </span>
            <span className="studio-recent-state">{state === 'failed' ? 'Échec' : state === 'success' ? 'Réussie' : 'En cours'}</span>
            {at && <time dateTime={at}>{date.format(new Date(at))}</time>}
            <span aria-hidden="true" className="studio-recent-go">→</span>
          </a>
        </li>
      })}</ul>
    </section>}
  </>
}

function TaskState({ state }: { state: string | null }) {
  return <span className={`studio-state studio-state-${state ?? 'waiting'}`}>{state ? stateLabels[state] ?? state : 'À venir'}</span>
}

function RunView({ kind, runId, rows, onRefresh }: {
  kind: RunKind; runId: string; rows: Execution[]; onRefresh: () => void
}) {
  const [run, setRun] = useState<Operation | null>(null)
  const [error, setError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const endpoint = `/api/airflow/operations/${kind}/${encodeURIComponent(runId)}`
  useEffect(() => {
    const request = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let terminalReads = 0
    async function load() {
      try {
        const response = await apiFetch(endpoint, { signal: request.signal })
        const data = await response.json()
        if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Suivi indisponible.')
        if (request.signal.aborted) return
        setRun(data)
        setError('')
        onRefresh()
        // Give Airflow callbacks time to write incident and sandbox evidence.
        if ((data.state === 'success' || data.state === 'failed') && ++terminalReads >= 3) return
      } catch (failure) {
        if (request.signal.aborted) return
        setError(failure instanceof Error ? failure.message : 'Suivi indisponible.')
      }
      timer = setTimeout(() => void load(), 5000)
    }
    void load()
    return () => { request.abort(); clearTimeout(timer) }
  }, [endpoint, onRefresh, refreshKey])

  const runRows = rows.filter(row => operationKind(row.source) === kind && row.run_id === runId)
  const schema = runRows.find(row => row.diagnosis?.id === 'R1')
  const schemaDiagnosis = schema?.diagnosis?.id === 'R1' ? schema.diagnosis : null
  const mismatch = runRows.find(row => row.diagnosis?.id === 'R7')
  const validation = runRows.find(row => row.result?.sandbox_validation)
  const evidence = validation?.result?.sandbox_validation
  const sandbox = rows.find(row => row.result?.sandbox_validation?.source_run_id === runId)
  const failure = runRows.find(row => row.result?.status === 'failed' && row.result.error && !row.diagnosis)
  const predicted = runRows.find(row => row.prediction)
  const prediction = predicted?.prediction
  const origin = run?.source_run_id
  const linkedSandbox = kind === 'recovery' ? rows.find(row =>
    row.source === 'sandbox' && row.recovery?.run_id === runId && row.recovery?.sandbox_run_id === row.run_id) : undefined
  const sourceRun = origin ?? (linkedSandbox && sandboxOrigin(linkedSandbox))
  const incident = runRows.find(row => row.diagnosis) ?? (sourceRun ? rows.find(row =>
    row.source === 'pipeline' && row.run_id === sourceRun && row.diagnosis) : undefined)
  const tasks = run?.tasks.slice().sort((a, b) => taskOrder.indexOf(a.id) - taskOrder.indexOf(b.id)) ?? []
  const settled = tasks.filter(task => task.state &&
    ['success', 'failed', 'upstream_failed', 'skipped', 'removed'].includes(task.state)).length
  const rejected = run?.reconciliation?.rejected ?? 0
  const reconciliation = run?.reconciliation ?? (mismatch?.diagnosis?.id === 'R7' ? mismatch.diagnosis : null)
  const title = run?.scenario === 'imported_csv' ? scenarioNames.imported_csv :
    run?.scenario && Object.hasOwn(scenarios, run.scenario) ? scenarios[run.scenario as Scenario].title : titles[kind]

  return <>
    <div className="studio-toolbar">
      <a className="text-link studio-back" href="#atelier-cloture">← Choisir un scénario</a>
      {incident && <a className="text-link" href={incidentHref(incident)}>Voir le dossier d’incident →</a>}
      <button type="button" className="button button-secondary" onClick={() => setRefreshKey(key => key + 1)}>Actualiser le suivi</button>
    </div>
    <section className="studio-hero studio-hero-run">
      <div><p className="studio-kicker">{titles[kind]}</p>
        <h1>{title}</h1>
        <code>{runId}</code>
        {origin && <a className="studio-origin" href={operationHref('closing', origin)}>← Incident d’origine</a>}
      </div>
      <div className="studio-current" role="status">
        {run?.state === 'failed' && reconciliation?.non_reconciled
          ? <span className="studio-state studio-state-failed">Blocage R7</span>
          : <TaskState state={run?.state ?? null} />}
      </div>
    </section>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {!run && !error && <p className="notice" role="status">Chargement du suivi Airflow…</p>}
    {run && <div className="studio-grid">
      <section className="panel studio-panel studio-progress">
        <h2 id="studio-progress-title">Progression des tâches</h2>
        {tasks.length ? <>
          <div className="studio-meter"><progress value={settled} max={tasks.length} aria-labelledby="studio-progress-title" />
            <span>{settled} / {tasks.length}</span>
          </div>
          <ol className="studio-tasks">{tasks.map(task => <li key={task.id}>
          <span>{taskNames[task.id] ?? task.id}</span><TaskState state={task.state} />
          </li>)}</ol></> : <p>Airflow prépare les tâches de cette exécution.</p>}
      </section>
      <div className="studio-outcomes">
        {predicted && <MemoryForecast row={predicted} />}
        {incident?.diagnosis?.id === 'DUP' && <section className="panel studio-panel">
          <h2>Transactions en double</h2>
          <p>{incident.diagnosis.probable_cause}</p>
          <a className="text-link" href={incidentHref(incident)}>
            {incident.diagnosis.conflicting_ids ? 'Examiner le conflit' : 'Analyser les copies avec l’agent'} →
          </a>
        </section>}
        {prediction && <section className="panel studio-panel">
          <h2>Prévision avant Silver</h2>
          {prediction.failure_score === null ? <p>Score indisponible pour cette exécution.</p> :
            <p><strong>{amount.format(prediction.failure_score)}</strong> · {prediction.alert === null ? 'Décision indisponible' : prediction.alert ? 'Alerte émise' : 'Aucune alerte'}</p>}
          <RiskReasons prediction={prediction} />
        </section>}
        {schemaDiagnosis && <section className="panel studio-panel">
          <h2>R1 · Diagnostic de schéma</h2>
          <p>{schemaDiagnosis.probable_cause}</p>
          {sandbox ? <a className="button button-secondary" href={operationHref('sandbox', sandbox.run_id)}>Voir le correctif validé →</a> :
            schemaDiagnosis.amount_candidates?.length ? <SandboxLaunch sourceRunId={runId}
              candidates={schemaDiagnosis.amount_candidates} suggestions={schemaDiagnosis.suggested_amount_columns ?? []} /> :
              <p>Aucun renommage de montant ne peut être proposé pour cet incident.</p>}
        </section>}
        {validation && evidence && <section className="panel studio-panel">
          <h2>Correctif validé</h2>
          {evidence.repair_kind === 'deduplicate' ? <p>{evidence.removed_rows} copie(s) exacte(s) retirée(s).</p> :
            <p><code>{evidence.source_column}</code> → <code>{evidence.target_column}</code></p>}
          <p><strong>{evidence.validated_rows} sur {evidence.input_rows}</strong> lignes Silver validées · Bronze v{evidence.bronze_version}</p>
          <p>{evidence.duplicates} doublon(s) · {evidence.critical_nulls} valeur(s) critique(s) manquante(s)</p>
          <RecoveryApproval row={validation} onRefresh={onRefresh} />
        </section>}
        {failure?.result?.error && <section className="panel studio-panel">
          <h2>{taskNames[failure.task_id] ?? failure.task_id}</h2>
          <p>{failure.result.error.message}</p>
        </section>}
        {kind !== 'sandbox' && <section className="panel studio-panel">
          <h2>Réconciliation & rapports Gold</h2>
          {reconciliation ? <div className={`studio-verdict ${reconciliation.non_reconciled ? 'studio-verdict-alert' : ''}`}>
            <strong>{reconciliation.non_reconciled ? 'R7 · Revue humaine requise' : 'Journées réconciliées'}</strong>
            <span>{reconciliation.non_reconciled} {reconciliation.non_reconciled > 1 ? 'jours' : 'jour'} en écart sur {reconciliation.days}</span>
          </div> : <p>{run.state === 'failed' || run.state === 'success'
            ? 'Aucun résultat de réconciliation pour cette exécution.'
            : 'Le résultat de la réconciliation apparaîtra après le contrôle Gold.'}</p>}
          {rejected > 0 && <p>{number.format(rejected)} transaction(s) rejetée(s) par Silver et conservée(s) à part avec leur motif.</p>}
          {mismatch?.diagnosis?.id === 'R7' && <ul className="studio-differences">{mismatch.diagnosis.examples.map(item =>
            <li key={item.date ?? ''}><time dateTime={item.date ?? undefined}>{gapDate(item)}</time><strong>{amount.format(gapDetails(item).value)}</strong></li>)}</ul>}
          {run.reports.length > 0 && <ul className="studio-reports">{run.reports.map(report =>
            <li key={report}><a href={`${endpoint}/reports/${report}`} download>
              {reports[report]} <span>↓ CSV</span>
            </a></li>)}</ul>}
        </section>}
        {runRows.length > 0 && <a className="text-link" href={executionsHref({ query: runId })}>Voir le détail des tâches et les logs →</a>}
      </div>
    </div>}
  </>
}

export default function ClosingStudio({ rows, filters, onRefresh }: {
  rows: Execution[]; filters: URLSearchParams; onRefresh: () => void
}) {
  const kind = filters.get('kind')
  const runId = filters.get('run')
  const requested = filters.get('scenario')
  const initialScenario = requested && Object.hasOwn(scenarios, requested) ? requested as Scenario : 'gold_balanced'
  return <div className="studio">
    {runId && (kind === 'closing' || kind === 'sandbox' || kind === 'recovery')
      ? <RunView key={JSON.stringify([kind, runId])} kind={kind} runId={runId} rows={rows} onRefresh={onRefresh} />
      : <LaunchPanel key={initialScenario} rows={rows} initialScenario={initialScenario}
        initialMode={requested || filters.get('mode') === 'demo' ? 'demo' : 'import'} />}
  </div>
}
