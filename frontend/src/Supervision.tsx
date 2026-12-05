import {
  type Execution, amount, approvalCandidates, airflowUrl, date, decisionLabel, executionKey, executionsHref,
  isCompletedRecovery, number, recordedAt, score, taskNames,
} from './airflow'

function ActivityItem({ row, hint }: { row: Execution; hint: string }) {
  const timestamp = recordedAt(row)
  return <li>
    <a className="activity-item" href={executionsHref({ row })}>
      <span>
        <strong>{row.diagnosis ? `${row.diagnosis.id} · ${row.diagnosis.label}` : (taskNames[row.task_id] ?? row.task_id)}</strong>
        <small>{hint}</small>
      </span>
      {timestamp && <time dateTime={timestamp}>{date.format(new Date(timestamp))}</time>}
      <span className="action-arrow" aria-hidden="true">↗</span>
    </a>
  </li>
}

export function Overview({ rows }: { rows: Execution[] }) {
  const silver = rows.filter(row => row.source === 'pipeline' && row.task_id === 'silver_clean')
  const failures = silver.filter(row => row.result?.status === 'failed')
  const approvals = approvalCandidates(rows)
  const completed = rows.filter(isCompletedRecovery)
  const incidents = rows.filter(row => row.source !== 'demo' && row.result?.status === 'failed').slice(0, 4)
  const latestScore = silver.filter(row => row.prediction?.status === 'scored' && row.prediction.failure_score !== null)
    .sort((first, second) => Date.parse(second.prediction!.scored_at) - Date.parse(first.prediction!.scored_at))[0]
  const prediction = latestScore?.prediction
  const stats = [
    { label: 'Tâches Silver suivies', value: silver.length, href: executionsHref({ source: 'pipeline', query: 'silver_clean' }), tone: 'neutral' },
    { label: 'Échecs Silver', value: failures.length, href: executionsHref({ source: 'pipeline', status: 'failed', query: 'silver_clean' }), tone: 'rose' },
    { label: 'Correctifs à approuver', value: approvals.length, href: executionsHref({ source: 'sandbox', status: 'approval' }), tone: 'amber' },
    { label: 'Reprises terminées', value: completed.length, href: executionsHref({ source: 'recovery', status: 'completed' }), tone: 'mint' },
  ]

  return <div className="overview">
    <div className="overview-top">
      <section className="bank-card" aria-labelledby="latest-score-title">
        <div className="bank-card-top">
          <h2 id="latest-score-title">Dernière prévision Silver</h2>
          <span className="bank-chip" aria-hidden="true" />
        </div>
        {prediction && prediction.failure_score !== null ? <>
          <div className="bank-score"><strong>{score.format(prediction.failure_score)}</strong><span>Score de risque</span></div>
          <div className="bank-card-bottom">
            <div>
              <p>{decisionLabel(prediction.alert)}{prediction.threshold !== null && ` · seuil ${score.format(prediction.threshold)}`}</p>
              <time dateTime={prediction.scored_at}>{date.format(new Date(prediction.scored_at))}</time>
            </div>
            <a href={executionsHref({ row: latestScore })}>Voir la prévision <span aria-hidden="true">↗</span></a>
          </div>
        </> : <p className="bank-empty">Aucune prévision Silver enregistrée pour la clôture bancaire.</p>}
      </section>
      <div className="overview-metrics" aria-label="Indicateurs de suivi Airflow">
        {stats.map(stat => <a className={`metric panel ${stat.tone}`} href={stat.href} key={stat.label}>
          <span>{stat.label}</span>
          <strong>{number.format(stat.value)}</strong>
          <span className="action-arrow" aria-hidden="true">↗</span>
        </a>)}
      </div>
    </div>

    <div className="overview-lists">
      <section className="panel activity-panel" aria-labelledby="approvals-title">
        <header className="section-heading"><h2 id="approvals-title">Approbations à traiter</h2>
          {approvals.length > 0 && <a className="text-link" href={executionsHref({ source: 'sandbox', status: 'approval' })}>Tout voir</a>}
        </header>
        {approvals.length ? <ul>{approvals.slice(0, 4).map(row => {
          const validation = row.result!.sandbox_validation!
          return <ActivityItem key={executionKey(row)} row={row}
            hint={validation.repair_kind === 'deduplicate'
              ? `${number.format(validation.removed_rows ?? 0)} copie(s) retirée(s) · ${number.format(validation.validated_rows)} lignes validées`
              : `${validation.source_column} → ${validation.target_column} · ${number.format(validation.validated_rows)} lignes`} />
        })}</ul> : <p className="empty-copy">Aucun correctif en attente d’approbation.</p>}
      </section>
      <section className="panel activity-panel" aria-labelledby="incidents-title">
        <header className="section-heading"><h2 id="incidents-title">Incidents récents</h2>
          <a className="text-link" href="#reception">Boîte de réception →</a>
        </header>
        {incidents.length ? <ul>{incidents.map(row => {
          const difference = row.diagnosis?.id === 'R7' ? row.diagnosis.examples[0]?.difference : undefined
          const task = taskNames[row.task_id] ?? row.task_id
          return <ActivityItem key={executionKey(row)} row={row} hint={difference === undefined
            ? (row.result?.error?.message ?? task) : `${task} · Écart de ${amount.format(difference)}`} />
        })}</ul> : <p className="empty-copy">Aucun incident enregistré dans le suivi de clôture.</p>}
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
