import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'

type Source = 'demo' | 'pipeline' | 'sandbox' | 'recovery'
type Recovery = {
  run_id: string
  sandbox_run_id: string
  approved_by: string
  approved_at: string
  status: 'approved' | 'submitted' | 'prepared' | 'completed' | 'refused' | 'failed'
  backup_created: boolean
}
type Diagnosis = {
  label: string
  probable_cause: string
  proposed_action: string
  validation: string
} & ({
  id: 'R1'
  missing_columns: string[]
  expected_columns: string[]
  observed_columns: string[]
} | {
  id: 'R7'
  days: number
  non_reconciled: number
  examples: { date: string; total_debits: number; total_credits: number; difference: number }[]
  recovery_allowed: false
  escalation: 'human_review_required'
})

type Execution = {
  dag_id: string
  run_id: string
  task_id: string
  source: Source
  validation_scenario: 'nominal' | 'missing_amount' | 'full_gold' | 'schema_recovery' | null
  prediction: null | {
    scored_at: string
    status: 'scored' | 'unavailable'
    failure_score: number | null
    threshold: number | null
    alert: boolean | null
  }
  result: null | {
    collected_at: string
    status: 'success' | 'failed'
    log_url: string | null
    error: { message: string } | null
    sandbox_validation: null | {
      source_run_id: string
      source_column: string
      target_column: string
      bronze_version: number
      input_rows: number
      validated_rows: number
      duplicates: number
      critical_nulls: number
    }
  }
  diagnosis: Diagnosis | null
  recovery?: Recovery | null
}

const sourceNames = {
  demo: 'Démonstration', pipeline: 'Clôture bancaire', sandbox: 'Bac à sable', recovery: 'Reprise ciblée',
}
const scenarioNames = {
  nominal: 'Validation · cas normal',
  missing_amount: 'Validation · colonne renommée',
  full_gold: 'Validation · clôture jusqu’à Gold',
  schema_recovery: 'Correctif R1 approuvé',
}
const recoveryLabels: Record<Recovery['status'], string> = {
  approved: 'Approuvée · en attente d’envoi',
  submitted: 'Envoyée à Airflow',
  prepared: 'Sauvegarde vérifiée · traitement en cours',
  completed: 'Reprise terminée',
  refused: 'Reprise refusée · R7',
  failed: 'Échec de la reprise',
}
const date = new Intl.DateTimeFormat('fr-FR', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Casablanca',
})
const score = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
const amount = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const pageSize = 12

function IncidentDiagnosis({ row, diagnosis }: { row: Execution; diagnosis: Diagnosis }) {
  return <details className="airflow-diagnosis">
    <summary>{diagnosis.id} · {diagnosis.label}</summary>
    <p>{diagnosis.probable_cause}</p>
    <dl>
      {diagnosis.id === 'R1' ? <>
        <dt>Colonnes manquantes</dt><dd>{diagnosis.missing_columns.join(', ')}</dd>
        <dt>Colonnes attendues</dt><dd>{diagnosis.expected_columns.join(', ')}</dd>
        <dt>Colonnes observées</dt><dd>{diagnosis.observed_columns.join(', ') || 'Aucune'}</dd>
      </> : <>
        <dt>Jours non réconciliés</dt><dd>{diagnosis.non_reconciled} sur {diagnosis.days}</dd>
        {diagnosis.examples.map(item => <div key={item.date}>
          <dt>{item.date}</dt>
          <dd>Débits {amount.format(item.total_debits)} · Crédits {amount.format(item.total_credits)} · Écart {amount.format(item.difference)}</dd>
        </div>)}
        <dt>Escalade</dt><dd>Revue humaine requise</dd>
      </>}
      <dt>{diagnosis.id === 'R1' ? 'Correction proposée' : 'Action proposée'}</dt><dd>{diagnosis.proposed_action}</dd>
      <dt>Validation</dt><dd>{diagnosis.validation}</dd>
    </dl>
    {diagnosis.id === 'R1' && row.source === 'pipeline' && row.validation_scenario === 'missing_amount' && row.result?.log_url &&
      <p><a href={new URL('/dags/datarescue_schema_repair_sandbox/grid', row.result.log_url).href}
        target="_blank" rel="noreferrer">Ouvrir le bac à sable dans Airflow</a></p>}
  </details>
}

function RecoveryApproval({ row, onChange }: { row: Execution; onChange: () => void }) {
  const [name, setName] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const recovery = row.recovery
  const canSubmit = !recovery || (recovery.sandbox_run_id === row.run_id && recovery.status === 'approved')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setPending(true)
    setError('')
    try {
      const response = await fetch('/api/airflow/recoveries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sandbox_run_id: row.run_id, approved_by: recovery?.approved_by ?? name, confirmed: true }),
      })
      if (!response.ok) {
        const body: { detail?: string } = await response.json()
        throw new Error(typeof body.detail === 'string' ? body.detail : 'La demande de reprise a échoué.')
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'La demande de reprise a échoué.')
    } finally {
      onChange()
      setPending(false)
    }
  }

  const logUrl = row.result?.log_url
  const airflowUrl = recovery && logUrl
    ? new URL('/dags/datarescue_schema_recovery/grid?dag_run_id=' + encodeURIComponent(recovery.run_id), logUrl).href
    : null
  return <div className="airflow-recovery">
    {recovery && <>
      <strong>{recoveryLabels[recovery.status]}</strong>
      <small>Approuvée par {recovery.approved_by} · {date.format(new Date(recovery.approved_at))}</small>
      {recovery.backup_created && <small>Copie Delta de Bronze vérifiée</small>}
      {airflowUrl && recovery.status !== 'approved' && <a href={airflowUrl} target="_blank" rel="noreferrer">Suivre la reprise dans Airflow</a>}
    </>}
    {canSubmit && <form onSubmit={submit}>
      {!recovery && <label>Nom de la personne qui approuve
        <input value={name} onChange={event => setName(event.target.value)} maxLength={100} required />
      </label>}
      <button className="airflow-refresh" disabled={pending || (!recovery && !name.trim())}>
        {pending ? 'Envoi en cours…' : recovery ? 'Réessayer l’envoi vers Airflow' : 'Approuver et relancer Silver'}
      </button>
    </form>}
    {error && <p role="alert">{error}</p>}
  </div>
}

export default function AirflowExecutions() {
  const [executions, setExecutions] = useState<Execution[]>([])
  const [source, setSource] = useState<Source | 'all'>('all')
  const [page, setPage] = useState(0)
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const request = new AbortController()
    fetch('/api/airflow/executions', { signal: request.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Impossible de charger les exécutions Airflow.')
        const data: { executions: Execution[] } = await response.json()
        setExecutions(data.executions)
      })
      .catch(() => {
        if (!request.signal.aborted) setError('Impossible de charger les exécutions Airflow.')
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false)
      })
    return () => request.abort()
  }, [revision])

  const visible = executions.filter(row => source === 'all' || row.source === source)
  const first = page * pageSize
  const refresh = () => {
    setLoading(true)
    setError('')
    setPage(0)
    setRevision(value => value + 1)
  }

  return <>
    <header className="intro">
      <div><p className="eyebrow">Supervision de la clôture bancaire</p><h1>Exécutions Airflow</h1></div>
      <button className="airflow-refresh" onClick={refresh} disabled={loading}>Actualiser</button>
    </header>
    <section className="panel runs airflow-runs" aria-labelledby="airflow-runs-heading">
      <div className="section-heading">
        <h2 id="airflow-runs-heading">Prévision et résultat</h2>
        <span className="muted-text" aria-live="polite">{visible.length} exécution{visible.length === 1 ? '' : 's'}</span>
      </div>
      <p className="muted-text">L’heure affichée est celle du Maroc.</p>
      <div className="filters">
        <label>Source<select value={source} onChange={event => {
          setSource(event.target.value as Source | 'all')
          setPage(0)
        }}>
          <option value="all">Toutes les sources</option>
          <option value="demo">Démonstration</option>
          <option value="pipeline">Clôture bancaire</option>
          <option value="sandbox">Bac à sable</option>
          <option value="recovery">Reprise ciblée</option>
        </select></label>
      </div>
      {loading && <p role="status">Chargement des exécutions…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !error && !visible.length && <p>Aucune exécution enregistrée pour cette source.</p>}
      {!!visible.length && <>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Exécution</th><th>Prévision avant la tâche</th><th>Résultat Airflow</th><th>Logs</th></tr></thead>
            <tbody>{visible.slice(first, first + pageSize).map(row => {
              const { prediction, result } = row
              const sandbox = result?.sandbox_validation
              const recordedAt = prediction?.scored_at ?? result?.collected_at
              return <tr key={JSON.stringify([row.dag_id, row.run_id, row.task_id])}>
                <td>
                  <strong>{row.task_id}</strong>
                  <small>{sourceNames[row.source]}{recordedAt && ` · ${date.format(new Date(recordedAt))}`}</small>
                  {row.validation_scenario && <small>{scenarioNames[row.validation_scenario]}</small>}
                  <code>{row.run_id}</code>
                </td>
                <td>{prediction?.status === 'scored' && prediction.failure_score !== null ? <>
                  <strong className="tabular">{score.format(prediction.failure_score)}</strong>
                  <small>{prediction.alert === null ? 'Décision indisponible' : prediction.alert ? 'Alerte émise' : 'Aucune alerte'}{prediction.threshold !== null && ` · seuil ${score.format(prediction.threshold)}`}</small>
                </> : <span>{row.source === 'sandbox' ? 'Test de correction' :
                  row.task_id === 'prepare_recovery' ? 'Contrôle avant relance' :
                  row.task_id === 'check_recovery_allowed' ? 'Contrôle après Gold' :
                  row.source === 'recovery' ? 'Reprise ciblée' :
                  prediction ? 'Score indisponible' : 'Aucune prévision enregistrée'}</span>}</td>
                <td>{result ? <>
                  <span className={`badge ${result.status === 'success' ? 'mint' : 'rose'}`}>
                    {row.diagnosis?.id === 'R7' ? 'Reprise refusée' : sandbox ? 'Correction validée en bac à sable' :
                      row.task_id === 'prepare_recovery' && result.status === 'success' ? 'Sauvegarde vérifiée' :
                      result.status === 'success' ? 'Réussite' : 'Échec'}
                  </span>
                  {result.status === 'success' && prediction?.alert === true && <small>Fausse alerte</small>}
                  {result.status === 'failed' && prediction?.alert === false && <small>Panne manquée</small>}
                  {result.error && <small>{result.error.message}</small>}
                  {row.diagnosis && <IncidentDiagnosis row={row} diagnosis={row.diagnosis} />}
                  {sandbox && <details className="airflow-diagnosis">
                    <summary>Résultat des contrôles Silver</summary>
                    <dl>
                      <dt>Incident d’origine</dt><dd><code>{sandbox.source_run_id}</code></dd>
                      <dt>Renommage testé</dt><dd><code>{sandbox.source_column} → {sandbox.target_column}</code></dd>
                      <dt>Version Delta Bronze</dt><dd>{sandbox.bronze_version}</dd>
                      <dt>Lignes Silver validées</dt><dd>{sandbox.validated_rows} sur {sandbox.input_rows}</dd>
                      <dt>Contrôles qualité</dt><dd>{sandbox.duplicates} doublon · {sandbox.critical_nulls} valeur critique manquante</dd>
                    </dl>
                    <RecoveryApproval row={row} onChange={() => setRevision(value => value + 1)} />
                  </details>}
                </> : 'Résultat en attente'}</td>
                <td>{result?.log_url ? <a href={result.log_url} target="_blank" rel="noreferrer" aria-label={`Voir les logs Airflow de ${row.run_id} dans un nouvel onglet`}>Voir les logs</a> : '—'}</td>
              </tr>
            })}</tbody>
          </table>
        </div>
        {visible.length > pageSize && <div className="pagination">
          <button disabled={page === 0} onClick={() => setPage(page - 1)}>Précédent</button>
          <span>{first + 1}–{Math.min(first + pageSize, visible.length)} sur {visible.length}</span>
          <button disabled={first + pageSize >= visible.length} onClick={() => setPage(page + 1)}>Suivant</button>
        </div>}
      </>}
    </section>
  </>
}
