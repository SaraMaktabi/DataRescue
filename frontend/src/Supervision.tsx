import { useEffect, useState, type CSSProperties } from 'react'
import Brand from './Brand'
import {
  type Execution, approvalCandidates, airflowUrl, date, decisionLabel, executionKey, executionsHref,
  incidentHref, isCompletedRecovery, number, score, taskNames,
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
      href: executionsHref({ source: 'pipeline', query: 'silver_clean' }), tone: 'neutral' },
    { label: 'Incidents à traiter', value: incidents.length, hint: `${number.format(inReview)} en revue humaine`,
      href: '#reception', tone: 'rose' },
    { label: 'Correctifs à approuver', value: approvals.length, hint: 'Testés sur une copie',
      href: executionsHref({ source: 'sandbox', status: 'approval' }), tone: 'amber' },
    { label: 'Reprises terminées', value: completed.length, hint: 'Clôture confirmée',
      href: executionsHref({ source: 'recovery', status: 'completed' }), tone: 'mint' },
  ]
  const distribution = [
    { label: 'À traiter', count: incidents.length, status: 'todo' },
    { label: 'En cours', count: inbox.filter(item => item.filter === 'active').length, status: 'active' },
    { label: 'Résolus', count: inbox.filter(item => item.filter === 'done').length, status: 'done' },
  ]
  const toDoShare = inbox.length ? incidents.length / inbox.length * 100 : 0
  const openShare = inbox.length ? (distribution[0].count + distribution[1].count) / inbox.length * 100 : 0

  return <div className="overview">
    <div className="overview-metrics" role="group" aria-label="Indicateurs de suivi Airflow">
      {stats.map(stat => <a className={`metric panel ${stat.tone}`} href={stat.href} key={stat.label}>
        <span>{stat.label}</span>
        <strong>{number.format(stat.value)}</strong>
        <small>{stat.hint}</small>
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
        <div className="overview-distribution-body">
          <div className="incident-ring" data-empty={inbox.length === 0} aria-hidden="true"
            style={{ '--todo-share': `${toDoShare}%`, '--open-share': `${openShare}%` } as CSSProperties}>
            <div><strong>{number.format(inbox.length)}</strong><span>Dossiers</span></div>
          </div>
          <ul className="distribution-legend" aria-label={`${number.format(inbox.length)} dossiers au total`}>
            {distribution.map(item => <li key={item.status} data-status={item.status}>
              <span>{item.label}</span><strong>{number.format(item.count)}</strong>
            </li>)}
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

export function Pipeline({ rows }: { rows: Execution[] }) {
  const logUrl = rows.find(row => row.source === 'pipeline' && row.result?.log_url)?.result?.log_url
  return <section aria-labelledby="pipeline-stages-title" className="pipeline-view">
    <header className="section-heading">
      <h2 id="pipeline-stages-title">Étapes de la clôture</h2>
      <a className="button button-secondary" href={airflowUrl('/dags/datarescue_daily_close/grid', logUrl)}
        target="_blank" rel="noreferrer">Ouvrir le DAG <span aria-hidden="true">↗</span></a>
    </header>
    <div className="stages">{stages.map(stage => <article className="stage" key={stage.name}>
      <h3>{stage.name}</h3>
      <div className="stage-folder">
        <p>{stage.description}</p>
        <ul>{stage.steps.map(task => <li key={task}>{taskNames[task]}</li>)}</ul>
      </div>
    </article>)}</div>
  </section>
}
