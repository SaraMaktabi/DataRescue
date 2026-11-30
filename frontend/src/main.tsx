import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import Landing from './Landing'
import AirflowExecutions from './AirflowExecutions'
import './style.css'

type Prediction = {
  run_id: string
  date: string
  task: string
  score: number
  alert: boolean
  failed: boolean
  diagnostic?: { cause: string; evidence: string; check: string; repair?: RepairPlan } | null
  prevention?: PreventionPlan | null
}

type PreventionPlan = { input_rows: number; volume_mean_7d: number; volume_delta_pct: number; old_limit_mb: number; new_limit_mb: number }
type PreventionEvent = PreventionPlan & { confirmed_at: string }
type RepairPlan = { old_limit_mb: number; new_limit_mb: number; observed_peak_mb: number }
type RepairEvent = RepairPlan & { confirmed_at: string; headroom_mb: number }
type LlmResult = { cause: string; evidence: string | null; check: string | null; model?: string }

type Metrics = {
  true_positives: number
  false_negatives: number
  false_positives: number
  recall: number | null
  accuracy: number
}

type ModelComparison = {
  model: string
  true_positives: string
  false_negatives: string
  false_positives: string
  recall: string
  accuracy: string
}

type DashboardData = {
  period: { start: string; end: string; rows: number }
  metrics: Metrics
  threshold: number
  predictions: Prediction[]
  explanations: Partial<Record<string, string[]>>
  comparison: ModelComparison[]
  repair_events?: Record<string, RepairEvent>
  prevention_events?: Record<string, PreventionEvent>
}

type ActivityTotals = { alerts: number; failures: number }
type ActivityPeriod = ActivityTotals & { start: string; end: string }

const outcomes = {
  detected: { label: 'Panne détectée', tone: 'mint' },
  false: { label: 'Fausse alerte', tone: 'amber' },
  missed: { label: 'Panne manquée', tone: 'rose' },
  success: { label: 'Succès', tone: 'muted' },
}
const taskNames: Record<string, string> = {
  bronze_ingest: 'Transactions', accounts_ingest: 'Comptes', fx_ingest: 'Taux de change',
  silver_clean: 'Nettoyage', pseudonymize: 'Pseudonymisation', join_accounts: 'Jointure des comptes',
  reconcile: 'Réconciliation', compute_balances: 'Calcul des soldes',
  aggregate_risk: 'Agrégation du risque', export_reporting: 'Export du rapport',
}
const stages = [
  { name: 'Bronze', label: 'Ingestion', tasks: ['bronze_ingest', 'accounts_ingest', 'fx_ingest'] },
  { name: 'Silver', label: 'Transformation', tasks: ['silver_clean', 'pseudonymize', 'join_accounts'] },
  { name: 'Gold', label: 'Contrôle et restitution', tasks: ['reconcile', 'compute_balances', 'aggregate_risk', 'export_reporting'] },
]
const factors: Record<string, string> = {
  input_null_rate_pct: 'Taux de valeurs manquantes',
  volume_delta_pct: 'Écart de volume',
  input_rows: 'Nombre de lignes',
  volume_mean_7d: 'Volume moyen sur 7 jours',
  is_month_end: 'Fin de mois',
  arrival_delay_min: 'Retard d’arrivée (min)',
  file_size_mb: 'Taille du fichier (Mo)',
  day_of_week: 'Jour de la semaine',
  task_id_reconcile: 'Identité de la tâche',
}
const number = new Intl.NumberFormat('fr-FR')
const percent = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 1 })
const score = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
const date = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const fullDate = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'UTC' })
const outcome = (row: Prediction): keyof typeof outcomes =>
  row.alert ? (row.failed ? 'detected' : 'false') : (row.failed ? 'missed' : 'success')
const pageSize = 8

function Badge({ row }: { row: Prediction }) {
  const { label, tone } = outcomes[outcome(row)]
  return <span className={`badge ${tone}`}>{label}</span>
}

function Activity({ predictions }: { predictions: Prediction[] }) {
  const days = new Map<string, ActivityTotals>()
  for (const row of predictions) {
    const totals = days.get(row.date) ?? { alerts: 0, failures: 0 }
    totals.alerts += Number(row.alert)
    totals.failures += Number(row.failed)
    days.set(row.date, totals)
  }
  const series = [...days.entries()].sort(([first], [second]) => first.localeCompare(second))
  const weeks: ActivityPeriod[] = []
  for (let start = 0; start < series.length; start += 7) {
    const slice = series.slice(start, start + 7)
    weeks.push(slice.reduce<ActivityPeriod>((total, [, day]) => ({
      ...total, alerts: total.alerts + day.alerts, failures: total.failures + day.failures,
    }), { start: slice[0][0], end: slice[slice.length - 1][0], alerts: 0, failures: 0 }))
  }
  const maximum = Math.max(1, ...weeks.flatMap(week => [week.alerts, week.failures]))
  return <article className="panel activity">
    <h2>Alertes et pannes</h2>
    <p className="activity-legend"><span>Alertes émises</span><span>Pannes simulées</span></p>
    <ul className="activity-chart" aria-label="Alertes et pannes par période de sept jours">
      {weeks.map(week => {
        const label = `${date.format(new Date(week.start))} au ${date.format(new Date(week.end))} · ${week.alerts} alertes, ${week.failures} pannes`
        return <li key={week.start} title={label} aria-label={label}>
          <span style={{ '--value': `${week.alerts / maximum * 100}%` } as CSSProperties} />
          <span style={{ '--value': `${week.failures / maximum * 100}%` } as CSSProperties} />
        </li>
      })}
    </ul>
    <div className="activity-dates" aria-hidden="true">{weeks.map(week =>
      <span key={week.start}>{date.format(new Date(week.start))}</span>
    )}</div>
  </article>
}

type DetailProps = {
  row: Prediction
  threshold: number
  explanation?: string[]
  repairEvent?: RepairEvent
  onRepair: (event: RepairEvent) => void
  preventionEvent?: PreventionEvent
  onPrevention: (event: PreventionEvent) => void
}

function Prevention({ runId, plan, event, onConfirm }: {
  runId: string; plan: PreventionPlan; event?: PreventionEvent; onConfirm: (event: PreventionEvent) => void
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function confirm() {
    setPending(true)
    setError('')
    try {
      const response = await fetch(`/api/prevention/${encodeURIComponent(runId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      })
      if (!response.ok) throw new Error()
      onConfirm(await response.json() as PreventionEvent)
    } catch {
      setError('Impossible d’enregistrer la décision. Réessaie.')
    } finally {
      setPending(false)
    }
  }

  return <div className="preventive-plan">
    <h3>Prévention simulée</h3>
    <p>{number.format(plan.input_rows)} lignes reçues, soit +{number.format(plan.volume_delta_pct)} % par rapport à la moyenne des sept exécutions précédentes.</p>
    <p>Mémoire proposée · {number.format(plan.old_limit_mb)} → {number.format(plan.new_limit_mb)} Mo</p>
    {event ? <p role="status">Décision simulée enregistrée le {new Date(event.confirmed_at).toLocaleString('fr-FR')}.</p>
      : <div className="repair-actions"><button disabled={pending} onClick={() => void confirm()}>
        {pending ? 'Enregistrement…' : 'Valider la prévention simulée'}
      </button></div>}
    {error && <p role="alert">{error}</p>}
  </div>
}

function Repair({ runId, plan, event, onRepair }: {
  runId: string; plan: RepairPlan; event?: RepairEvent; onRepair: (event: RepairEvent) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function submit() {
    setPending(true)
    setError('')
    try {
      const response = await fetch(`/api/repairs/${encodeURIComponent(runId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      })
      if (!response.ok) throw new Error('La simulation n’a pas pu être enregistrée. Réessaie.')
      onRepair(await response.json() as RepairEvent)
      setConfirming(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Simulation indisponible.')
    } finally {
      setPending(false)
    }
  }

  return <section className="panel execution-card" aria-labelledby="repair-title">
    <h2 id="repair-title">Relance simulée</h2>
    <p>Limite mémoire proposée de {number.format(plan.new_limit_mb)} Mo (au lieu de {number.format(plan.old_limit_mb)} Mo).</p>
    {event ? <div role="status">
      <p><strong>{event.headroom_mb >= 0 ? 'Pic historique couvert' : 'Limite insuffisante'}</strong></p>
      <p>Pic enregistré de {number.format(event.observed_peak_mb)} Mo, marge simulée de {number.format(event.headroom_mb)} Mo.</p>
      <p className="muted-text">Décision enregistrée le {new Date(event.confirmed_at).toLocaleString('fr-FR')}.</p>
    </div> : <>
      <p className="muted-text">La simulation compare le pic enregistré à la nouvelle limite. Aucune tâche réelle n’est relancée.</p>
      <div className="repair-actions">
        {confirming ? <>
          <button className="repair-primary" disabled={pending} onClick={() => void submit()}>
            {pending ? 'Simulation en cours…' : 'Confirmer la simulation'}
          </button>
          <button disabled={pending} onClick={() => { setConfirming(false); setError('') }}>Annuler</button>
        </> : <button className="repair-primary" onClick={() => setConfirming(true)}>Préparer la relance</button>}
      </div>
      {error && <p role="alert">{error}</p>}
    </>}
  </section>
}

function LlmAnalysis({ runId }: { runId: string }) {
  const [result, setResult] = useState<LlmResult | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function analyze() {
    setPending(true)
    setError('')
    try {
      const response = await fetch(`/api/diagnostics/${encodeURIComponent(runId)}/analysis`, { method: 'POST' })
      const body = await response.json()
      if (!response.ok) throw new Error(body.detail)
      setResult(body as LlmResult)
    } catch (reason) {
      setError(reason instanceof Error && reason.message ? reason.message : 'Analyse LLM indisponible.')
    } finally {
      setPending(false)
    }
  }

  return <section className="panel execution-card execution-assistant" aria-labelledby="llm-title">
    <h2 id="llm-title">Analyse LLM</h2>
    {result ? <div role="status">
      <p><strong>{result.cause}</strong></p>
      {result.evidence && <p className="muted-text">{result.evidence}</p>}
      {result.check && <p>{result.check}</p>}
      {result.model && <p className="muted-text">Modèle · {result.model}</p>}
    </div> : <div className="repair-actions">
      <button disabled={pending} onClick={() => void analyze()}>
        {pending ? 'Analyse en cours…' : 'Analyser la panne'}
      </button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>
}

function Detail({ row, threshold, explanation, repairEvent, onRepair, preventionEvent, onPrevention }: DetailProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus({ preventScroll: true }), [])

  return (
    <article className="execution-detail" aria-labelledby="execution-title">
      <nav className="execution-breadcrumb" aria-label="Fil d’Ariane">
        <a href="#executions">Exécutions</a><span aria-hidden="true">/</span>
        <span aria-current="page">{taskNames[row.task] ?? row.task}</span>
      </nav>
      <header className="execution-header">
        <div>
          <p className="eyebrow">Exécution simulée · {fullDate.format(new Date(row.date))}</p>
          <h1 id="execution-title" ref={heading} tabIndex={-1}>{taskNames[row.task] ?? row.task}</h1>
          <p className="run-id">{row.run_id}</p>
        </div>
        <Badge row={row} />
      </header>

      <div className="execution-summary">
        <section className="bank-card execution-risk" aria-labelledby="risk-title">
          <div className="bank-card-top"><h2 id="risk-title">Avant · score XGBoost</h2><span className="bank-chip" aria-hidden="true" /></div>
          <strong className="execution-score">{score.format(row.score)}</strong>
          <div className="risk-meter" style={{ '--threshold': `${threshold * 100}%` } as CSSProperties}>
            <meter min="0" max="1" value={row.score} aria-label="Score de risque" />
          </div>
          <p>Seuil {score.format(threshold)} · {row.alert ? 'Alerte émise' : 'Aucune alerte'}</p>
          {row.prevention && <Prevention runId={row.run_id} plan={row.prevention}
            event={preventionEvent} onConfirm={onPrevention} />}
        </section>
        <section className="panel execution-card execution-outcome" aria-labelledby="outcome-title">
          <h2 id="outcome-title">Après · résultat simulé</h2>
          <strong>{row.failed ? 'Tâche en panne' : 'Tâche réussie'}</strong>
        </section>
      </div>

      <div className="execution-analysis">
        <section className="panel execution-card" aria-labelledby="shap-title">
          <h2 id="shap-title">Facteurs SHAP</h2>
          {explanation?.length ? <>
            <p className="muted-text">Facteurs qui ont augmenté le score de risque.</p>
            <ol className="factors">{explanation.map(item => {
              const match = /^(.*) \(([^)]+)\)$/.exec(item)
              const name = match?.[1] ?? item
              return <li key={item}><span>{factors[name] ?? name}</span>{match && <code>{match[2]}</code>}</li>
            })}</ol>
          </> : <p className="muted-text">Aucune explication enregistrée pour cette exécution.</p>}
        </section>
        {row.failed && <div className="execution-actions">
          <section className="panel execution-card" aria-labelledby="diagnostic-title">
            <h2 id="diagnostic-title">Diagnostic après exécution</h2>
            {row.diagnostic ? <>
              <p><strong>{row.diagnostic.cause}</strong></p>
              <p className="muted-text">{row.diagnostic.evidence}</p>
              <p>{row.diagnostic.check}</p>
            </> : <p className="muted-text">Cause indéterminée</p>}
          </section>
          <LlmAnalysis runId={row.run_id} />
          {row.diagnostic?.repair && <Repair runId={row.run_id} plan={row.diagnostic.repair}
            event={repairEvent} onRepair={onRepair} />}
        </div>}
      </div>
    </article>
  )
}

function Comparison({ models }: { models: ModelComparison[] }) {
  const names: Record<string, string> = { random_forest: 'Random Forest', xgboost: 'XGBoost', isolation_forest: 'Isolation Forest' }
  const comparisons = [
    ['Pannes détectées', 'true_positives', 'mint'],
    ['Pannes manquées', 'false_negatives', 'rose'],
    ['Fausses alertes', 'false_positives', 'amber'],
  ] as const
  const maxCount = Math.max(1, ...models.flatMap(model => comparisons.map(([, key]) => Number(model[key]))))
  return <section className="panel comparison">
    <h2>Comparaison des modèles</h2>
    <p className="muted-text">Même période de test et même budget d’alertes en validation.</p>
    {!models.length && <p>Le tableau comparatif est indisponible.</p>}
    <div className="model-grid">{models.map(model => <article className="model" key={model.model}>
      <h3>{names[model.model] ?? model.model}</h3>
      {comparisons.map(([label, key, tone]) => <div className="bar-item" key={key}>
        <div><span>{label}</span><strong>{model[key]}</strong></div>
        <div className="track" aria-hidden="true"><span className={tone} style={{ width: `${Number(model[key]) / maxCount * 100}%` }} /></div>
      </div>)}
      <footer>Rappel <strong>{percent.format(Number(model.recall))}</strong> · Accuracy <strong>{percent.format(Number(model.accuracy))}</strong></footer>
    </article>)}</div>
  </section>
}

const dashboardPages = {
  '#supervision': 'Vue d’ensemble',
  '#executions': 'Exécutions simulées',
  '#airflow': 'Exécutions Airflow',
  '#pipeline-cloture': 'Pipeline',
  '#modeles': 'Modèles',
} as const

type DashboardRoute = keyof typeof dashboardPages
const executionRoute = '#executions/'

function DashboardLayout({ view, children }: { view: DashboardRoute; children: ReactNode }) {
  return <div className="app">
    <aside className="dashboard-sidebar" aria-label="Navigation Prevyn">
      <nav aria-label="Tableau de bord">
        <a href="#accueil">Accueil</a>
        {Object.entries(dashboardPages).map(([route, label]) =>
          <a key={route} href={route} aria-current={view === route ? 'page' : undefined}>{label}</a>
        )}
      </nav>
    </aside>
    <main>{children}</main>
  </div>
}

function executionId(route: string) {
  try {
    return decodeURIComponent(route.slice(executionRoute.length))
  } catch {
    return ''
  }
}

function Dashboard({ data, view, runId }: { data: DashboardData; view: DashboardRoute; runId?: string }) {
  const [task, setTask] = useState('')
  const [filter, setFilter] = useState('')
  const [day, setDay] = useState('')
  const [sortBy, setSortBy] = useState('date')
  const [page, setPage] = useState(0)
  const selected = runId === undefined ? undefined : data.predictions.find(row => row.run_id === runId)
  const [repairEvents, setRepairEvents] = useState(data.repair_events ?? {})
  const [preventionEvents, setPreventionEvents] = useState(data.prevention_events ?? {})
  const contextualRows = useMemo(() => data.predictions.filter(row =>
    (!day || row.date === day) && (!filter || outcome(row) === filter),
  ), [data.predictions, day, filter])
  const counts = useMemo(() => data.predictions.reduce<Record<string, number>>((acc, row) => {
    acc[row.task] = (acc[row.task] ?? 0) + 1
    return acc
  }, {}), [data.predictions])
  const visible = contextualRows.filter(row => !task || row.task === task)
    .sort((a, b) => sortBy === 'score'
      ? b.score - a.score || b.date.localeCompare(a.date)
      : b.date.localeCompare(a.date) || b.score - a.score)
  const pages = Math.max(1, Math.ceil(visible.length / pageSize))
  const dates = [...new Set(data.predictions.map(row => row.date))].sort().reverse()
  const change = (setter: (value: string) => void, value: string) => {
    setter(value)
    setPage(0)
  }
  const resetFilters = () => {
    setTask('')
    setFilter('')
    change(setDay, '')
  }
  const investigate = (result: string, taskId = '') => {
    setTask(taskId)
    setFilter(result)
    change(setDay, '')
    window.location.hash = '#executions'
  }

  return <DashboardLayout view={view}>
      {runId !== undefined ? (
        selected ? <Detail key={selected.run_id} row={selected} threshold={data.threshold}
          explanation={data.explanations[selected.run_id]} repairEvent={repairEvents[selected.run_id]}
          onRepair={event => setRepairEvents(previous => ({ ...previous, [selected.run_id]: event }))}
          preventionEvent={preventionEvents[selected.run_id]}
          onPrevention={event => setPreventionEvents(previous => ({ ...previous, [selected.run_id]: event }))} />
          : <section className="panel execution-card"><h1>Exécution introuvable</h1><p><a href="#executions">Retour aux exécutions</a></p></section>
      ) : <>
      <header className="intro">
        <div><p className="eyebrow">Supervision de la clôture bancaire</p><h1>{dashboardPages[view]}</h1></div>
        <div className="period"><span className="data-tag">Historique simulé</span><p>{date.format(new Date(data.period.start))} – {date.format(new Date(data.period.end))} {data.period.end.slice(0, 4)}</p></div>
      </header>
      {view === '#supervision' && <>
        <section className="bank-card" aria-labelledby="active-model-title">
          <div className="bank-card-top">
            <span>Modèle actif</span>
            <span className="bank-chip" aria-hidden="true" />
          </div>
          <h2 id="active-model-title">XGBoost</h2>
          <div className="bank-card-bottom">
            <dl>
              <div><dt>Seuil d’alerte</dt><dd>{score.format(data.threshold)}</dd></div>
              <div><dt>Exactitude</dt><dd>{percent.format(data.metrics.accuracy)}</dd></div>
            </dl>
            <a href="#modeles">Comparer les modèles</a>
          </div>
        </section>
        <section className="metrics" aria-label="Résultats du test">
          <article className="panel metric muted">
            <span>Rappel des pannes</span>
            <strong>{data.metrics.recall === null ? '—' : percent.format(data.metrics.recall)}</strong>
            <span>Sur {number.format(data.metrics.true_positives + data.metrics.false_negatives)} pannes simulées</span>
          </article>
          {([
            ['Pannes détectées', data.metrics.true_positives, 'mint', 'detected'],
            ['Pannes manquées', data.metrics.false_negatives, 'rose', 'missed'],
            ['Fausses alertes', data.metrics.false_positives, 'amber', 'false'],
          ] as const).map(([label, value, tone, key]) => <button key={key}
            className={`panel metric ${tone}`} onClick={() => investigate(key)}>
            <span>{label}</span><strong>{number.format(value)}</strong><span className="metric-action">Voir les exécutions</span>
          </button>)}
        </section>
        <Activity predictions={data.predictions} />
      </>}
      {view === '#modeles' && <Comparison models={data.comparison} />}
      {view === '#pipeline-cloture' &&
            <section className="panel pipeline">
              <div className="section-heading"><h2>Pipeline de clôture</h2><span className="muted-text">Exécutions par tâche</span></div>
              <div className="stages">{stages.map(stage => <div className="stage" key={stage.name}>
                <h3>{stage.name}</h3>
                <div className="stage-folder">
                  <p>{stage.label}</p>
                  {stage.tasks.map(id => <button className="task" key={id} onClick={() => investigate('', id)}>
                    <span>{taskNames[id]}</span><strong>{counts[id] ?? 0}</strong>
                  </button>)}
                </div>
              </div>)}</div>
            </section>}
      {view === '#executions' && <section className="panel runs">
              <div className="section-heading"><h2>Historique des tâches</h2><span className="muted-text" aria-live="polite">{number.format(visible.length)} résultats</span></div>
              <div className="filters">
                <label>Résultat<select value={filter} onChange={event => change(setFilter, event.target.value)}>
                  <option value="">Tous les résultats</option>
                  {Object.entries(outcomes).map(([key, option]) => <option key={key} value={key}>{option.label}</option>)}
                </select></label>
                <label>Tâche<select value={task} onChange={event => change(setTask, event.target.value)}>
                  <option value="">Toutes les tâches</option>
                  {Object.entries(taskNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select></label>
                <label>Date<select value={day} onChange={event => change(setDay, event.target.value)}>
                  <option value="">Toutes les dates</option>
                  {dates.map(value => <option key={value}>{value}</option>)}
                </select></label>
                <label>Tri<select value={sortBy} onChange={event => change(setSortBy, event.target.value)}>
                  <option value="date">Plus récentes</option><option value="score">Risque le plus élevé</option>
                </select></label>
              </div>
              {(filter || task || day) && <button className="reset-filters" onClick={resetFilters}>Effacer les filtres</button>}
              <div className="table-scroll"><table>
                <thead><tr><th>Date</th><th>Tâche</th><th>Score de risque</th><th>Résultat de la prédiction</th></tr></thead>
                <tbody>{visible.slice(page * pageSize, (page + 1) * pageSize).map(row =>
                  <tr key={row.run_id}>
                    <td>{date.format(new Date(row.date))}</td>
                    <td><a className="row-link" href={executionRoute + encodeURIComponent(row.run_id)}>{taskNames[row.task] ?? row.task}</a></td>
                    <td><span className={`run-score tabular${row.alert ? ' is-alert' : ''}`}>
                      {score.format(row.score)}
                      {row.alert && <span className="run-score-indicator" role="img" title="Seuil d’alerte atteint" aria-label="Seuil d’alerte atteint">•</span>}
                    </span></td><td><Badge row={row} /></td>
                  </tr>)}
                  {!visible.length && <tr><td colSpan={4}>Aucune exécution pour ces filtres.</td></tr>}
                </tbody>
              </table></div>
              <div className="pagination">
                <button disabled={page === 0} onClick={() => setPage(page - 1)}>Précédent</button>
                <span>{visible.length ? `${number.format(page * pageSize + 1)}–${number.format(Math.min((page + 1) * pageSize, visible.length))} sur ${number.format(visible.length)}` : '0 résultat'}</span>
                <button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Suivant</button>
              </div>
            </section>}
      </>}
  </DashboardLayout>
}

function DashboardPage({ view, runId }: { view: DashboardRoute; runId?: string }) {
  const [data, setData] = useState<DashboardData | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    fetch('/api/dashboard').then(async (response): Promise<DashboardData> => {
      if (!response.ok) throw new Error((await response.json()).detail || 'Chargement indisponible.')
      return response.json()
    }).then(setData).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Chargement indisponible.'))
  }, [])
  if (error) return <main className="notice"><h1>DataRescue</h1><p role="alert">{error}</p></main>
  if (!data) return <main className="notice"><p role="status">Chargement du tableau de bord…</p></main>
  return <Dashboard data={data} view={view} runId={runId} />
}

function App() {
  const [route, setRoute] = useState(window.location.hash)
  useEffect(() => {
    const navigate = () => {
      setRoute(window.location.hash)
      if (window.location.hash !== '#pipeline') window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  useEffect(() => {
    if (route === '#pipeline') document.getElementById('pipeline')?.scrollIntoView()
  }, [route])
  if (route.startsWith(executionRoute)) return <DashboardPage view="#executions" runId={executionId(route)} />
  if (route === '#airflow') return <DashboardLayout view="#airflow"><AirflowExecutions /></DashboardLayout>
  return Object.hasOwn(dashboardPages, route) ? <DashboardPage view={route as DashboardRoute} /> : <Landing />
}

const root = document.getElementById('root')
if (!root) throw new Error('Élément racine React introuvable.')
createRoot(root).render(<App />)
