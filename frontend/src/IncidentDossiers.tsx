import {
  amount, date, decisionLabel, decisionLabels, executionKey, executionsHref, gapDate, gapDetails, incidentHref, number,
  operationHref, operationKind, recoveryLabels, score, sourceNames, taskNames,
  type Execution,
} from './airflow'
import { incidentAction, incidentTitle, incidentWorkflow, isTestIncident } from './incidentWorkflow'
import IncidentAgent from './IncidentAgent'
import ImpactGraph from './ImpactGraph'
import { DecisionPanel, HandoffPanel, TeamPanel } from './IncidentWorkspace'
import MemoryForecast from './MemoryForecast'
import RiskReasons from './RiskReasons'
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
  if (origin.decision) events.push({
    title: `Incident ${decisionLabels[origin.decision.outcome].toLowerCase()} par ${origin.decision.author}`,
    detail: origin.decision.reason, at: origin.decision.created_at, tone: 'success',
  })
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
    decision_finale: origin.decision ?? null,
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

function showSection(id: string) {
  const section = document.getElementById(id)
  if (section instanceof HTMLDetailsElement) section.open = true
  section?.scrollIntoView({ block: 'start' })
  section?.focus({ preventScroll: true })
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
  const action = incidentAction(origin, rows)
  const incident = { dag_id: origin.dag_id, run_id: origin.run_id, task_id: origin.task_id }
  const closed = origin.decision ?? null
  const recovering = recovery?.status === 'approved' || recovery?.status === 'submitted' || recovery?.status === 'prepared'
  const canAnalyze = !closed && (diagnosis.id === 'R1' || diagnosis.id === 'DUP') && origin.source === 'pipeline' &&
    origin.task_id === 'silver_clean' &&
    (origin.validation_scenario === 'imported_csv' || origin.validation_scenario === 'missing_amount')
  const unknownIncident = !closed && diagnosis.id === 'UNKNOWN' && origin.source === 'pipeline' && origin.result?.status === 'failed'
  const conflict = diagnosis.id === 'DUP' && diagnosis.conflicting_ids > 0
  const actionSection = closed ? 'final-decision' : reconciliation || conflict ? 'recovery-decision' : canAnalyze && !recovery && !evidence ? 'repair-options'
    : action.href === incidentHref(origin) ? 'technical-record' : null

  return <div className="dossier-layout">
    <nav className="panel dossier-list" aria-label="Dossiers enregistrés">
      <h2>Incidents enregistrés</h2>
      {incidents.map(row => {
        const timestamp = row.result?.ended_at ?? row.result?.collected_at
        return <a key={executionKey(row)} href={incidentHref(row)} aria-current={row === origin ? 'page' : undefined}>
          <strong>{incidentTitle(row)}</strong>
          <small>{isTestIncident(row) ? 'Scénario de test' : sourceNames[row.source]}
            {timestamp && ` · ${date.format(new Date(timestamp))}`}</small>
          {row.assignee && <span className="incident-owner">{row.assignee}</span>}
        </a>
      })}
    </nav>
    <article className="dossier-main">
      <header className="dossier-hero">
        <div className="dossier-context">
          <span className={`dossier-status ${tone ? `dossier-${tone}` : ''}`}>{action.status}</span>
          {isTestIncident(origin) && <span>Scénario de test</span>}
          {origin.assignee && <span>{origin.assignee}</span>}
        </div>
        <h2>{incidentTitle(origin)}</h2>
        <p>{diagnosis.probable_cause}</p>
        <div className="dossier-action">
          <div><span>{closed ? 'Décision finale' : 'Prochaine action'}</span>
            <p>{closed ? closed.reason : reconciliation ? 'Vérifie les écarts de totaux qui bloquent la clôture.'
              : recovery?.status === 'completed' ? 'Les rapports Gold sont disponibles.'
              : evidence ? 'Les résultats du test restent consultables dans le dossier.'
              : diagnosis.proposed_action}</p>
          </div>
          {actionSection ? <button type="button" className="button" onClick={() => showSection(actionSection)}>
            {closed ? 'Voir la décision' : actionSection === 'repair-options' ? 'Vérifier le correctif' : action.action} <span aria-hidden="true">↓</span>
          </button> : <a className="button" href={action.href}>{action.action} <span aria-hidden="true">→</span></a>}
        </div>
      </header>
      {canAnalyze && !conflict && <ol className="panel incident-path" aria-label="Étapes du traitement">
        <li data-state="done"><span>Diagnostic</span><small>Disponible</small></li>
        <li data-state={evidence ? 'done' : 'current'}><span>Test sur une copie</span><small>{evidence ? 'Validé' : 'Correctif à vérifier'}</small></li>
        <li data-state={recovery ? 'done' : evidence ? 'current' : 'waiting'}><span>Approbation</span><small>{recovery ? 'Enregistrée' : evidence ? 'À décider' : 'En attente'}</small></li>
        <li data-state={reconciliation || recovery?.status === 'refused' ? 'blocked' : recovery?.status === 'completed' ? 'done' : recovery ? 'current' : 'waiting'}>
          <span>Contrôle des totaux</span><small>{reconciliation || recovery?.status === 'refused' ? 'Écart détecté'
            : recovery?.status === 'completed' ? 'Équilibrés' : 'En attente'}</small></li>
      </ol>}
      {dossier.prediction?.proposed_action && <section className="panel dossier-section">
        <h3>Alerte reçue avant Silver</h3>
        <RiskReasons prediction={dossier.prediction} />
      </section>}
      <ImpactGraph taskId={origin.task_id} rule={diagnosis.id} />
      {((canAnalyze && !conflict) || unknownIncident) &&
        <IncidentAgent key={executionKey(origin)} origin={origin} rows={rows} onRefresh={onRefresh} unknown={unknownIncident} />}
      {conflict && !recovery && !reconciliation && <section id="recovery-decision" tabIndex={-1} className="panel dossier-section">
        <h3>Transactions à vérifier</h3>
        <p>{number.format(diagnosis.conflicting_ids)} identifiants sur {number.format(diagnosis.duplicate_ids)} désignent des transactions différentes.</p>
        <p>Vérifie les écritures auprès de l’équipe source et consigne sa décision dans le suivi d’équipe.</p>
      </section>}
      {(reconciliation?.id === 'R7' || (recovery && !(canAnalyze && !conflict))) && <section id="recovery-decision" tabIndex={-1}
        className="panel dossier-section dossier-decision" data-tone={reconciliation?.id === 'R7' || recovery?.status === 'refused' ? 'alert'
          : recovery?.status === 'completed' ? 'ok' : undefined}>
        <header>
          <span className="dossier-decision-icon" aria-hidden="true">{reconciliation?.id === 'R7' ? '!' : recovery?.status === 'completed' ? '✓' : '…'}</span>
          <div>
            <h3>{reconciliation?.id === 'R7' ? 'Reprise bloquée : écart de totaux' : recovery?.status === 'completed' ? 'Totaux équilibrés, clôture terminée' : 'Contrôle des totaux et reprise'}</h3>
            <p>{reconciliation?.id === 'R7' ? 'Aucune relance n’est possible tant que les totaux ne concordent pas. Une revue humaine est obligatoire.'
              : recovery?.status === 'completed' ? 'La reprise a publié les rapports Gold.' : recovery ? recoveryLabels[recovery.status] : ''}</p>
          </div>
        </header>
        <dl className="dossier-facts">
          {reconciliation?.id === 'R7' && <div data-tone="alert"><dt>Journées en écart</dt>
            <dd>{number.format(reconciliation.non_reconciled)}<small> / {number.format(reconciliation.days)}</small></dd></div>}
          {recovery && <div><dt>Approuvée par</dt><dd>{recovery.approved_by}</dd></div>}
          {recovery && <div><dt>Le</dt><dd>{date.format(new Date(recovery.approved_at))}</dd></div>}
        </dl>
        {reconciliation?.id === 'R7' && reconciliation.examples.length > 0 && <ul className="dossier-differences">
          {reconciliation.examples.map(item => <li key={item.date ?? ''}>
            <time dateTime={item.date ?? undefined}>{gapDate(item)}</time>
            <span>{gapDetails(item).detail}</span>
            <strong>{amount.format(gapDetails(item).value)}</strong>
          </li>)}</ul>}
        {recovery && recovery.status !== 'approved' && <a className="text-link" href={operationHref('recovery', recovery.run_id)}>
          Voir la reprise et ses rapports →
        </a>}
      </section>}
      {(closed || recovery?.status !== 'completed') && <DecisionPanel key={`decision-${executionKey(origin)}`}
        incident={incident} decision={closed} recovering={recovering} onRefresh={onRefresh} />}
      <HandoffPanel key={`handoff-${executionKey(origin)}`} incident={incident} />
      <TeamPanel key={`team-${executionKey(origin)}`} incident={incident} onRefresh={onRefresh} />
      <details className="panel dossier-section dossier-technical" id="technical-record" tabIndex={-1}>
        <summary>Détails techniques et chronologie</summary>
        <div className="technical-content">
          <p>{diagnosis.id} · {stage}</p>
          <code>{origin.run_id}</code>
          <div className="dossier-actions">
            <button type="button" className="button button-secondary" onClick={() => exportDossier(origin, dossier)}>Exporter le dossier (JSON)</button>
            <a className="text-link" href={kind ? operationHref(kind, origin.run_id) : executionsHref({ row: origin })}>Ouvrir l’exécution →</a>
          </div>
          <MemoryForecast row={origin} />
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
          <section className="technical-timeline">
            <h3>Chronologie</h3>
            <ol className="dossier-timeline">{events.map((event, index) => <li key={index} className={event.tone ? `dossier-${event.tone}` : ''}>
              <div><strong>{event.title}</strong><time dateTime={event.at}>{date.format(new Date(event.at))}</time></div>
              {event.detail && <p>{event.detail}</p>}
              {event.row && <a className="text-link" href={executionsHref({ row: event.row })}>Ouvrir le détail de la tâche</a>}
            </li>)}</ol>
          </section>
        </div>
      </details>
    </article>
  </div>
}
