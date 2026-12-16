import {
  amount, date, decisionLabel, executionKey, executionsHref, incidentHref, number,
  operationHref, operationKind, recoveryLabels, score, sourceNames, taskNames,
  type Execution,
} from './airflow'
import { incidentWorkflow } from './incidentWorkflow'
import IncidentAgent from './IncidentAgent'
import MemoryForecast from './MemoryForecast'
import './incident-dossiers.css'

type Event = { title: string; detail?: string; at: string; tone?: 'success' | 'alert'; row?: Execution }

function buildDossier(origin: Execution, rows: Execution[]) {
  const { attempts, approved, sandbox, recovery, recoveryRows, reconciliation } = incidentWorkflow(origin, rows)
  const evidence = sandbox?.result?.sandbox_validation
  const stage = origin.diagnosis?.id === 'R7' || (origin.diagnosis?.id === 'DUP' && origin.diagnosis.conflicting_ids)
    ? 'Revue humaine requise'
    : recovery ? recoveryLabels[recovery.status] : evidence ? 'Correctif validé'
    : attempts.length ? 'Validation refusée' : 'Diagnostic disponible'
  const tone = recovery?.status === 'completed' || (!recovery && evidence) ? 'success'
    : origin.diagnosis?.id === 'R7' || recovery?.status === 'refused' || recovery?.status === 'failed' ? 'alert' : undefined
  const events: Event[] = []
  const prediction = origin.prediction ?? rows.find(row =>
    row.dag_id === origin.dag_id && row.run_id === origin.run_id && row.prediction)?.prediction ?? null
  if (prediction) events.push({
    title: 'Prévision avant Silver', at: prediction.scored_at,
    detail: prediction.failure_score === null ? 'Score indisponible'
      : `Score ${score.format(prediction.failure_score)} · ${decisionLabel(prediction.alert)}`,
  })
  if (origin.result) {
    events.push({
      title: `Échec · ${taskNames[origin.task_id] ?? origin.task_id}`,
      detail: origin.diagnosis?.id === 'R1' ? 'Le schéma reçu diffère du schéma attendu.'
        : origin.result.error?.message,
      at: origin.result.ended_at ?? origin.result.collected_at, tone: 'alert', row: origin,
    }, {
      title: `Diagnostic ${origin.diagnosis?.id} · ${origin.diagnosis?.label}`,
      detail: origin.diagnosis?.probable_cause, at: origin.result.collected_at,
    })
  }
  for (const attempt of attempts) {
    if (!attempt.result) continue
    const validation = attempt.result.sandbox_validation
    events.push({
      title: validation ? 'Correctif validé en bac à sable' : 'Validation en bac à sable refusée',
      detail: validation ? (validation.repair_kind === 'deduplicate'
        ? `${validation.removed_rows} copie(s) retirée(s) · ${validation.validated_rows} transactions conservées`
        : `${validation.source_column} → ${validation.target_column} · ${number.format(validation.validated_rows)} / ${number.format(validation.input_rows)} lignes`)
        : attempt.result.error?.message,
      at: attempt.result.ended_at ?? attempt.result.collected_at, tone: validation ? 'success' : 'alert', row: attempt,
    })
  }
  for (const approval of approved) {
    if (!approval.recovery) continue
    events.push({ title: 'Reprise approuvée', detail: approval.recovery.approved_by, at: approval.recovery.approved_at })
  }
  for (const row of recoveryRows) {
    if (!row.result) continue
    const success = row.result.status === 'success'
    events.push({
      title: row.diagnosis?.id === 'R7' ? 'Reprise bloquée par R7' : taskNames[row.task_id] ?? row.task_id,
      detail: row.diagnosis?.probable_cause ?? row.result.error?.message,
      at: row.result.ended_at ?? row.result.collected_at, tone: success ? 'success' : 'alert', row,
    })
  }
  events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  return { prediction, evidence, recovery, reconciliation, stage, tone, events }
}

function exportDossier(origin: Execution, dossier: ReturnType<typeof buildDossier>) {
  const payload = {
    version: 1,
    source: { dag_id: origin.dag_id, run_id: origin.run_id, task_id: origin.task_id },
    prediction: dossier.prediction,
    diagnostic: origin.diagnosis,
    correctif_valide: dossier.evidence ?? null,
    approbation: dossier.recovery ?? null,
    reconciliation: dossier.reconciliation,
    statut: dossier.stage,
    chronologie: dossier.events.map(({ title, detail, at, row }) => ({ title, detail, at, run_id: row?.run_id })),
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `prevyn-${origin.diagnosis?.id}-${origin.run_id.replace(/[^\w.-]/g, '_')}.json`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function IncidentDossiers({ rows, selected, onRefresh }: {
  rows: Execution[]; selected: string | null; onRefresh: () => void
}) {
  const incidents = rows.filter(row => row.diagnosis || row.result?.status === 'failed')
  const origin = selected ? incidents.find(row => executionKey(row) === selected) : incidents[0]
  if (!origin?.diagnosis) return <p className="notice">{selected ? 'Dossier introuvable.' : 'Aucun incident enregistré.'}</p>
  const diagnosis = origin.diagnosis
  const dossier = buildDossier(origin, rows)
  const { evidence, recovery, reconciliation, stage, tone, events } = dossier
  const kind = operationKind(origin.source)

  return <div className="dossier-layout">
    <nav className="panel dossier-list" aria-label="Dossiers enregistrés">
      <h2>Incidents enregistrés</h2>
      {incidents.map(row => {
        const timestamp = row.result?.ended_at ?? row.result?.collected_at
        return <a key={executionKey(row)} href={incidentHref(row)} aria-current={row === origin ? 'page' : undefined}>
          <strong>{row.diagnosis?.id} · {row.diagnosis?.label}</strong>
          <small>{sourceNames[row.source]}{timestamp && ` · ${date.format(new Date(timestamp))}`}</small>
          <code title={row.run_id}>{row.run_id}</code>
        </a>
      })}
    </nav>
    <article className="dossier-main">
      <header className="dossier-hero">
        <span className={`dossier-status ${tone ? `dossier-${tone}` : ''}`}>{stage}</span>
        <h2>{diagnosis.id} · {diagnosis.label}</h2>
        <p>{diagnosis.probable_cause}</p>
        <code>{origin.run_id}</code>
        <div className="dossier-actions">
          <button type="button" className="button button-secondary" onClick={() => exportDossier(origin, dossier)}>
            Exporter le dossier (JSON)
          </button>
          <a className="text-link" href={kind ? operationHref(kind, origin.run_id) : executionsHref({ row: origin })}>Ouvrir l’exécution →</a>
        </div>
      </header>
      <MemoryForecast row={origin} />
      {((diagnosis.id === 'UNKNOWN' && origin.source === 'pipeline' && origin.result?.status === 'failed')
        || ((diagnosis.id === 'R1' || diagnosis.id === 'DUP') && origin.source === 'pipeline'
          && origin.task_id === 'silver_clean'
          && (origin.validation_scenario === 'imported_csv' || origin.validation_scenario === 'missing_amount'))) &&
        <IncidentAgent key={executionKey(origin)} origin={origin} rows={rows} onRefresh={onRefresh}
          unknown={diagnosis.id === 'UNKNOWN'} />}
      {diagnosis.id === 'R1' && <section className="panel dossier-section">
        <h3>Correction du schéma</h3>
        <div className="dossier-compare">
          <div><small>Avant</small><strong>{evidence?.source_column ?? (diagnosis.suggested_amount_columns?.length === 1
            ? diagnosis.suggested_amount_columns[0] : 'Colonne à identifier')}</strong>
            <p>Manquante dans le schéma reçu · {diagnosis.missing_columns.join(', ')}</p></div>
          <div><small>{evidence ? 'Après validation' : 'Schéma attendu'}</small>
            <strong>{evidence?.target_column ?? diagnosis.missing_columns.join(', ')}</strong>
            <p>{evidence ? `${number.format(evidence.validated_rows)} lignes validées sur ${number.format(evidence.input_rows)}`
              : 'En attente d’un correctif validé.'}</p></div>
        </div>
        {evidence && <p className="dossier-meta">
          Bronze v{evidence.bronze_version} · {number.format(evidence.duplicates)} doublon · {number.format(evidence.critical_nulls)} valeur critique manquante
        </p>}
        <details><summary>Colonnes observées</summary><p>{diagnosis.observed_columns.join(', ') || 'Aucune'}</p></details>
      </section>}
      {(recovery || reconciliation?.id === 'R7') && <section className="panel dossier-section">
        <h3>Décision de reprise</h3>
        {recovery && <p>Approuvée par <strong>{recovery.approved_by}</strong> le {date.format(new Date(recovery.approved_at))}.</p>}
        {reconciliation?.id === 'R7' ? <>
          <p><strong>Revue humaine requise</strong> · {number.format(reconciliation.non_reconciled)} sur {number.format(reconciliation.days)} journées en écart.</p>
          <ul className="dossier-differences">{reconciliation.examples.map(item => <li key={item.date}>
            <time dateTime={item.date}>{item.date}</time><strong>{amount.format(item.difference)}</strong>
          </li>)}</ul>
        </> : recovery?.status === 'completed' && <p>La reprise a franchi R7, publié les rapports Gold et terminé la clôture.</p>}
        {recovery && recovery.status !== 'approved' && <a className="text-link" href={operationHref('recovery', recovery.run_id)}>
          Voir la reprise et ses rapports →
        </a>}
      </section>}
      <section className="panel dossier-section">
        <h3>Chronologie</h3>
        <ol className="dossier-timeline">{events.map((event, index) => <li key={index} className={event.tone ? `dossier-${event.tone}` : ''}>
          <div><strong>{event.title}</strong><time dateTime={event.at}>{date.format(new Date(event.at))}</time></div>
          {event.detail && <p>{event.detail}</p>}
          {event.row && <a className="text-link" href={executionsHref({ row: event.row })}>Ouvrir le détail de la tâche</a>}
        </li>)}</ol>
      </section>
    </article>
  </div>
}
