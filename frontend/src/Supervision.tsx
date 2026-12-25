import { apiFetch } from './auth'
import { useEffect, useState, type CSSProperties } from 'react'
import Brand from './Brand'
import {
  type Execution, approvalCandidates, airflowUrl, date, decisionLabel, executionKey, executionsHref,
  incidentHref, isCompletedRecovery, number, scenarioNames, score, taskNames,
} from './airflow'
import { inboxItems, incidentTitle, isTestIncident, loadActiveSandboxes, type ActiveSandbox } from './incidentWorkflow'
import OverviewActivity from './OverviewActivity'

export function Overview({ rows }: { rows: Execution[] }) {
  const [activeSandboxes, setActiveSandboxes] = useState<ActiveSandbox[]>([])
  useEffect(() => {
    const request = new AbortController()
    loadActiveSandboxes(request.signal).then(runs => {
      if (!request.signal.aborted) setActiveSandboxes(runs)
    }).catch(() => {
      if (!request.signal.aborted) setActiveSandboxes([])
    })
    return () => request.abort()
  }, [rows])

  const silver = rows.filter(row => row.source === 'pipeline' && row.task_id === 'silver_clean')
  const successful = silver.filter(row => row.result?.status === 'success').length
  const failures = silver.filter(row => row.result?.status === 'failed').length
  const approvals = approvalCandidates(rows)
  const completed = rows.filter(isCompletedRecovery)
  const inbox = inboxItems(rows, activeSandboxes)
  const incidents = inbox.filter(item => item.filter === 'todo')
    .sort((first, second) => Number(isTestIncident(first.row)) - Number(isTestIncident(second.row)) ||
      Number(second.status === 'Revue humaine requise') - Number(first.status === 'Revue humaine requise'))
  const inReview = incidents.filter(item => item.status === 'Revue humaine requise').length
  const latestScore = silver.filter(row => row.prediction?.status === 'scored' && row.prediction.failure_score !== null)
    .sort((first, second) => Date.parse(second.prediction!.scored_at) - Date.parse(first.prediction!.scored_at))[0]
  const prediction = latestScore?.prediction
  const stats = [
    { label: 'Contrôles Silver terminés', value: successful + failures,
      hint: `${number.format(successful)} réussis · ${number.format(failures)} en échec`,
      href: executionsHref({ source: 'pipeline', query: 'silver_clean' }), tone: 'neutral',
      meter: successful + failures ? successful / (successful + failures) : null, meterLabel: 'Taux de réussite' },
    { label: 'Incidents à traiter', value: incidents.length, hint: `${number.format(inReview)} en revue humaine`,
      href: '#reception', tone: 'rose', meter: incidents.length ? inReview / incidents.length : null, meterLabel: 'Part en revue humaine' },
    { label: 'Correctifs à approuver', value: approvals.length, hint: 'Testés sur une copie',
      href: executionsHref({ source: 'sandbox', status: 'approval' }), tone: 'amber' },
    { label: 'Reprises terminées', value: completed.length, hint: 'Clôture confirmée',
      href: executionsHref({ source: 'recovery', status: 'completed' }), tone: 'mint' },
  ]
  const distribution = [
    { label: 'À traiter', count: incidents.length, status: 'todo' },
    { label: 'En cours', count: inbox.filter(item => item.filter === 'active').length, status: 'active' },
    { label: 'Clos', count: inbox.filter(item => item.filter === 'done').length, status: 'done' },
  ]
  const [ringFocus, setRingFocus] = useState<string | null>(null)
  const visibleStates = distribution.filter(item => item.count > 0)
  const gap = visibleStates.length > 1 ? 1.6 : 0
  let cursor = 0
  const segments = visibleStates.map(item => {
    const share = item.count / inbox.length * 100
    const segment = { ...item, share, offset: cursor + gap / 2, length: Math.max(share - gap, 0.5) }
    cursor += share
    return segment
  })
  const focused = distribution.find(item => item.status === ringFocus)

  return <div className="overview">
    <div className="overview-metrics" role="group" aria-label="Indicateurs de suivi Airflow">
      {stats.map(stat => <a className={`metric panel ${stat.tone}`} href={stat.href} key={stat.label}>
        <span>{stat.label}</span>
        <strong>{number.format(stat.value)}</strong>
        <small>{stat.hint}</small>
        {'meter' in stat && typeof stat.meter === 'number' && <span className="metric-meter" title={`${stat.meterLabel} · ${Math.round(stat.meter * 100)} %`}>
          <i style={{ width: `${stat.meter * 100}%` }} />
        </span>}
        <span className="action-arrow" aria-hidden="true">↗</span>
      </a>)}
    </div>
    <div className="overview-primary">
      <section className="bank-card" aria-labelledby="latest-score-title">
        <div className="bank-card-top">
          <h2 id="latest-score-title">Dernière prévision Silver</h2>
          <span className="bank-wordmark"><Brand size={20} /></span>
        </div>
        <div className="bank-card-hardware" aria-hidden="true">
          <span className="bank-chip" /><span className="bank-contactless"><i /><i /><i /></span>
        </div>
        {prediction && prediction.failure_score !== null ? <>
          <div className="bank-score"><strong>{score.format(prediction.failure_score)}</strong><span>Score de risque</span></div>
          {prediction.reasons?.[0] && <p className="bank-reason">{prediction.reasons[0].text}</p>}
          <div className="bank-card-bottom">
            <div>
              <p className="bank-decision" data-alert={prediction.alert === true}>{decisionLabel(prediction.alert)}
                {prediction.threshold !== null && ` · seuil ${score.format(prediction.threshold)}`}</p>
              <time dateTime={prediction.scored_at}>{date.format(new Date(prediction.scored_at))}
                {isTestIncident(latestScore) && ' · Scénario de test'}</time>
            </div>
            <a href={executionsHref({ row: latestScore })}>Voir la prévision <span aria-hidden="true">↗</span></a>
          </div>
        </> : <p className="bank-empty">La prévision s’affichera après le premier calcul du score de risque.</p>}
      </section>
      <OverviewActivity rows={silver} />
    </div>

    <div className="overview-secondary">
      <section className="panel overview-panel work-queue" aria-labelledby="work-queue-title">
        <header className="section-heading"><h2 id="work-queue-title">Incidents prioritaires</h2>
          <a className="text-link" href="#reception">Boîte de réception <span aria-hidden="true">↗</span></a>
        </header>
        {incidents.length ? <ul>{incidents.slice(0, 4).map(({ row, at, status, action, href }) => <li key={executionKey(row)}>
          <div>
            <a className="queue-title" href={incidentHref(row)}>{incidentTitle(row)}</a>
            <small>{status}{isTestIncident(row) && ' · Scénario de test'}{row.assignee && ` · ${row.assignee}`}
              {at && ` · ${date.format(new Date(at))}`}</small>
          </div>
          <a className="button button-secondary" href={href}>{action} <span aria-hidden="true">→</span></a>
        </li>)}</ul> : <p className="overview-empty">Aucun incident en attente d’une action.</p>}
      </section>
      <section className="panel overview-panel overview-distribution" aria-labelledby="incident-distribution-title">
        <header className="section-heading"><h2 id="incident-distribution-title">État des incidents</h2></header>
        <div className="overview-distribution-body" data-focus={ringFocus ?? undefined}
          onMouseLeave={() => setRingFocus(null)}>
          <svg className="incident-ring" viewBox="0 0 120 120" role="img"
            aria-label={distribution.map(item => `${item.label} ${item.count}`).join(', ')}>
            <circle className="incident-ring-track" cx="60" cy="60" r="48" pathLength={100} />
            {segments.map(item => <circle key={item.status} className="incident-ring-arc" data-status={item.status}
              data-dim={ringFocus && ringFocus !== item.status ? '' : undefined}
              cx="60" cy="60" r="48" pathLength={100}
              strokeDasharray={`${item.length} ${100 - item.length}`} strokeDashoffset={-item.offset}
              onMouseEnter={() => setRingFocus(item.status)}>
              <title>{`${item.label} · ${item.count} (${Math.round(item.share)} %)`}</title>
            </circle>)}
            <text x="60" y="57" textAnchor="middle" className="incident-ring-value">
              {number.format(focused ? focused.count : inbox.length)}
            </text>
            <text x="60" y="74" textAnchor="middle" className="incident-ring-label">
              {focused ? focused.label : 'Dossiers'}
            </text>
          </svg>
          <ul className="distribution-legend" aria-label={`${number.format(inbox.length)} dossiers au total`}>
            {distribution.map(item => {
              const share = inbox.length ? item.count / inbox.length * 100 : 0
              return <li key={item.status} data-status={item.status}
                data-dim={ringFocus && ringFocus !== item.status ? '' : undefined}
                onMouseEnter={() => setRingFocus(item.status)}>
                <span>{item.label}</span>
                <strong>{number.format(item.count)}<small>{Math.round(share)} %</small></strong>
                <i aria-hidden="true"><b style={{ width: `${share}%` }} /></i>
              </li>
            })}
          </ul>
        </div>
      </section>
    </div>
  </div>
}

const stages = [
  { name: 'Bronze', description: 'Vérification et ingestion',
    steps: ['extract_transactions', 'bronze_ingest'] },
  { name: 'Silver', description: 'Prévision, nettoyage et qualité',
    steps: ['predict_silver_failure', 'silver_clean', 'quality_check_transactions', 'continue_to_gold'] },
  { name: 'Gold', description: 'Agrégation, réconciliation et clôture',
    steps: ['gold_daily_account_summary', 'gold_daily_merchant_summary', 'gold_reconciliation_check',
      'lineage_update', 'report_export', 'check_recovery_allowed', 'notify_completion'] },
]

type StepState = 'success' | 'failed' | 'skipped' | 'running' | 'waiting'
type RunDetails = { state: string; tasks: { id: string; state: string | null }[]; reports?: string[] }
const stepLabels: Record<StepState, string> = {
  success: 'Réussie', failed: 'En échec', skipped: 'Non lancée', running: 'En cours', waiting: 'Sans résultat',
}
const layerTheme: Record<string, string> = { Bronze: 'bronze', Silver: 'silver', Gold: 'gold' }

function duration(row?: Execution) {
  const start = row?.result?.started_at, end = row?.result?.ended_at
  if (!start || !end) return null
  const seconds = Math.max(0, (Date.parse(end) - Date.parse(start)) / 1000)
  return seconds < 60 ? `${seconds.toFixed(seconds < 10 ? 1 : 0)} s` : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`
}

export function Pipeline({ rows }: { rows: Execution[] }) {
  const closing = rows.filter(row => row.source === 'pipeline' && row.dag_id === 'datarescue_daily_close' && row.result)
  const logUrl = closing.find(row => row.result?.log_url)?.result?.log_url
  const finished = (row: Execution) => Date.parse(row.result?.ended_at ?? row.result?.collected_at ?? '') || 0
  const latestRun = [...closing].sort((a, b) => finished(b) - finished(a))[0]?.run_id
  const latest = new Map(closing.filter(row => row.run_id === latestRun).map(row => [row.task_id, row]))
  const history = (task: string) => {
    const runs = closing.filter(row => row.task_id === task)
    return { ok: runs.filter(row => row.result?.status === 'success').length, ko: runs.filter(row => row.result?.status === 'failed').length }
  }
  const [details, setDetails] = useState<RunDetails | null>(null)
  const [detailsState, setDetailsState] = useState<'loading' | 'ok' | 'error'>('loading')
  useEffect(() => {
    if (!latestRun) return
    const request = new AbortController()
    setDetailsState('loading')
    apiFetch(`/api/airflow/operations/closing/${encodeURIComponent(latestRun)}`, { signal: request.signal })
      .then(response => { if (!response.ok) throw new Error(); return response.json() as Promise<RunDetails> })
      .then(data => { if (!request.signal.aborted) { setDetails(data); setDetailsState('ok') } })
      .catch(() => { if (!request.signal.aborted) { setDetails(null); setDetailsState('error') } })
    return () => request.abort()
  }, [latestRun])
  const loadingDetails = Boolean(latestRun) && detailsState === 'loading'
  const airflowState = new Map(details?.tasks.map(task => [task.id, task.state]) ?? [])
  const stateOf = (task: string): StepState => {
    const status = airflowState.get(task) ?? latest.get(task)?.result?.status
    return status === 'success' ? 'success' : status === 'failed' ? 'failed'
      : status === 'upstream_failed' || status === 'skipped' ? 'skipped'
      : status === 'running' || status === 'queued' || status === 'scheduled' ? 'running' : 'waiting'
  }
  const allSteps = stages.flatMap(stage => stage.steps)
  const done = allSteps.filter(task => stateOf(task) === 'success').length
  const failedTask = allSteps.find(task => stateOf(task) === 'failed')
  const latestAt = latestRun ? Math.max(...[...latest.values()].map(finished)) : 0
  const scenario = latest.values().next().value?.validation_scenario
  let index = 0

  return <section aria-labelledby="pipeline-stages-title" className="pl">
    <header className="pl-run panel" data-state={failedTask ? 'failed' : latestRun ? 'success' : 'waiting'} aria-busy={loadingDetails}>
      <div className="pl-run-ring" style={{ '--value': allSteps.length ? done / allSteps.length * 100 : 0 } as CSSProperties}>
        <strong>{done}<small>/{allSteps.length}</small></strong>
      </div>
      <div className="pl-run-copy">
        <span className="pl-kicker">Dernière clôture</span>
        <h2 id="pipeline-stages-title">{!latestRun ? 'Aucune clôture exécutée'
          : loadingDetails ? 'Lecture de l’état dans Airflow…'
          : failedTask ? <>Arrêtée à <em>{taskNames[failedTask] ?? failedTask}</em></>
          : detailsState === 'error' ? 'État partiel · Airflow injoignable'
          : done === allSteps.length ? 'Clôture complète, rapports publiés' : 'Clôture partielle'}</h2>
        {latestRun && <p>
          {latestAt > 0 && <time dateTime={new Date(latestAt).toISOString()}>{date.format(new Date(latestAt))}</time>}
          {scenario && <> · {scenarioNames[scenario] ?? scenario}</>}
          {details?.reports?.length ? <> · {details.reports.length} rapport{details.reports.length > 1 ? 's' : ''} publié{details.reports.length > 1 ? 's' : ''}</> : null}
          {' · '}<code>{latestRun}</code>
        </p>}
      </div>
      <a className="button button-secondary" href={airflowUrl('/dags/datarescue_daily_close/grid', logUrl)}
        target="_blank" rel="noreferrer">Ouvrir le DAG <span aria-hidden="true">↗</span></a>
    </header>

    <div className="pl-flow">{stages.map((stage, stageIndex) => <article className="pl-layer panel" key={stage.name}
      data-layer={layerTheme[stage.name]}>
      <header>
        <span className="pl-medal" aria-hidden="true">{stage.name[0]}</span>
        <div><h3>{stage.name}</h3><p>{stage.description}</p></div>
        <span className="pl-layer-count">{stage.steps.filter(task => stateOf(task) === 'success').length}/{stage.steps.length}</span>
      </header>
      <ol className="pl-steps">{stage.steps.map(task => {
        index += 1
        const state = stateOf(task)
        const { ok, ko } = history(task)
        const time = duration(latest.get(task))
        return <li key={task} data-state={state}>
          <span className="pl-node" aria-hidden="true">{state === 'success' ? '✓' : state === 'failed' ? '✕' : state === 'skipped' ? '–' : String(index).padStart(2, '0')}</span>
          <div className="pl-step">
            <strong>{taskNames[task] ?? task}</strong>
            <code>{task}</code>
            {ok + ko > 0 && <span className="pl-history" title={`${ok} réussite(s), ${ko} échec(s) sur toutes les clôtures`}>
              <i style={{ flexGrow: ok || (ko ? 0 : 1) } as CSSProperties} data-kind={ok ? 'ok' : 'none'} />
              {ko > 0 && <i style={{ flexGrow: ko } as CSSProperties} data-kind="ko" />}
            </span>}
          </div>
          <span className="pl-meta">
            {time ?? (loadingDetails && state === 'waiting' ? '…' : stepLabels[state])}
            {ok + ko > 0 && <small>{ok} ✓{ko > 0 && <> · {ko} ✕</>}</small>}
          </span>
        </li>
      })}</ol>
      {stageIndex < stages.length - 1 && <span className="pl-arrow" aria-hidden="true">→</span>}
    </article>)}</div>
    {detailsState === 'error' && latestRun && <p className="notice" role="status">
      Airflow ne répond pas : seules les tâches enregistrées par le collecteur affichent un résultat.
    </p>}
    <ul className="pl-legend" aria-label="Légende">
      <li data-state="success"><i />Réussie lors de la dernière clôture</li>
      <li data-state="failed"><i />En échec</li>
      <li data-state="skipped"><i />Non lancée (tâche amont en échec)</li>
      <li><span className="pl-history pl-history-demo"><i data-kind="ok" style={{ flexGrow: 3 } as CSSProperties} /><i data-kind="ko" /></span>Historique réussites / échecs</li>
    </ul>
  </section>
}
