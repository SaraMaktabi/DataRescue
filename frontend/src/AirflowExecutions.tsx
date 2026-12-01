import { useEffect, useState } from 'react'

type Source = 'demo' | 'pipeline'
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
  validation_scenario: 'nominal' | 'missing_amount' | 'full_gold' | null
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
  }
  diagnosis: Diagnosis | null
}

const sourceNames = { demo: 'Démonstration', pipeline: 'Clôture bancaire' }
const scenarioNames = {
  nominal: 'Validation · cas normal',
  missing_amount: 'Validation · colonne renommée',
  full_gold: 'Validation · clôture jusqu’à Gold',
}
const date = new Intl.DateTimeFormat('fr-FR', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Casablanca',
})
const score = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
const amount = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const pageSize = 12

function IncidentDiagnosis({ diagnosis }: { diagnosis: Diagnosis }) {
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
  </details>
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
          const value = event.target.value
          setSource(value === 'demo' || value === 'pipeline' ? value : 'all')
          setPage(0)
        }}>
          <option value="all">Toutes les sources</option>
          <option value="demo">Démonstration</option>
          <option value="pipeline">Clôture bancaire</option>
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
                </> : <span>{row.task_id === 'check_recovery_allowed' ? 'Contrôle après Gold' :
                  prediction ? 'Score indisponible' : 'Aucune prévision enregistrée'}</span>}</td>
                <td>{result ? <>
                  <span className={`badge ${result.status === 'success' ? 'mint' : 'rose'}`}>
                    {row.diagnosis?.id === 'R7' ? 'Reprise refusée' : result.status === 'success' ? 'Réussite' : 'Échec'}
                  </span>
                  {result.status === 'success' && prediction?.alert === true && <small>Fausse alerte</small>}
                  {result.status === 'failed' && prediction?.alert === false && <small>Panne manquée</small>}
                  {result.error && <small>{result.error.message}</small>}
                  {row.diagnosis && <IncidentDiagnosis diagnosis={row.diagnosis} />}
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
