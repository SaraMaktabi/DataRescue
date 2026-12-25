import { apiFetch } from './auth'
import { decisionLabels, incidentHref, operationHref, recordedAt, recoveryLabels, sandboxOrigin, type Execution } from './airflow'

export type InboxFilter = 'todo' | 'active' | 'done'
export type ActiveSandbox = { run_id: string; source_run_id: string }

export async function loadActiveSandboxes(signal: AbortSignal): Promise<ActiveSandbox[]> {
  const response = await apiFetch('/api/airflow/sandboxes/active', { signal })
  if (!response.ok) throw new Error('Suivi indisponible')
  const data: { runs: ActiveSandbox[] } = await response.json()
  return data.runs
}

export function incidentWorkflow(origin: Execution, rows: Execution[]) {
  const attempts = (origin.diagnosis?.id === 'R1' || origin.diagnosis?.id === 'DUP') && origin.source === 'pipeline'
    ? rows.filter(row => row.source === 'sandbox' && sandboxOrigin(row) === origin.run_id)
    : []
  const approved = attempts.filter(row => row.recovery?.sandbox_run_id === row.run_id)
  const sandbox = approved[0] ?? attempts.find(row => row.result?.sandbox_validation)
  const recovery = sandbox?.recovery
  const recoveryRows = recovery ? rows.filter(row => row.source === 'recovery' && row.run_id === recovery.run_id) : []
  const reconciliation = recoveryRows.find(row => row.diagnosis?.id === 'R7')?.diagnosis
    ?? (origin.diagnosis?.id === 'R7' ? origin.diagnosis : null)
  return { attempts, approved, sandbox, recovery, recoveryRows, reconciliation }
}

export function incidentTitle(row: Execution) {
  const diagnosis = row.diagnosis
  if (diagnosis?.id === 'R1' && diagnosis.missing_columns.length === 1 && diagnosis.missing_columns[0] === 'amount') {
    return 'Colonne des montants manquante'
  }
  if (diagnosis?.id === 'R7') return 'Écart de réconciliation'
  return diagnosis?.label ?? row.task_id
}

export function isTestIncident(row: Execution) {
  return row.source === 'demo' ||
    (row.source === 'pipeline' && row.validation_scenario !== null && row.validation_scenario !== 'imported_csv')
}

export function incidentAction(row: Execution, rows: Execution[], activeSandbox?: ActiveSandbox) {
  const { attempts, sandbox, recovery, recoveryRows, reconciliation } = incidentWorkflow(row, rows)
  const href = incidentHref(row)
  const at = (recoveryRows[0] && recordedAt(recoveryRows[0])) ??
    recovery?.approved_at ?? (attempts[0] && recordedAt(attempts[0])) ?? recordedAt(row)
  const item = { row, at }
  const todo = (status: string, action: string, destination = href) =>
    ({ ...item, filter: 'todo' as const, status, action, href: destination })
  if (row.decision) return { ...item, at: row.decision.created_at, filter: 'done' as const,
    status: decisionLabels[row.decision.outcome], action: 'Consulter le dossier', href }
  if (reconciliation?.id === 'R7') return todo('Revue humaine requise', 'Examiner l’écart')
  if (recovery?.status === 'completed') return { ...item, filter: 'done' as const, status: 'Reprise terminée',
    action: 'Consulter les rapports', href: operationHref('recovery', recovery.run_id) }
  if (recovery?.status === 'failed') return todo('Échec de la reprise', 'Examiner la reprise', operationHref('recovery', recovery.run_id))
  if (recovery?.status === 'approved' && sandbox) {
    return todo('Envoi à confirmer', 'Réessayer l’envoi', operationHref('sandbox', sandbox.run_id))
  }
  if (recovery) return { ...item, filter: 'active' as const, status: recoveryLabels[recovery.status],
    action: 'Suivre la reprise', href: operationHref('recovery', recovery.run_id) }
  if (sandbox) return todo('Correctif testé sur une copie', 'Approuver la reprise', operationHref('sandbox', sandbox.run_id))
  if (activeSandbox) return { ...item, filter: 'active' as const, status: 'Test du correctif en cours',
    action: 'Suivre la validation', href: operationHref('sandbox', activeSandbox.run_id) }
  if (row.diagnosis?.id === 'R1' && row.diagnosis.amount_candidates?.length) {
    return todo(attempts.length ? 'Dernier test en échec' : 'Renommage à vérifier',
      'Vérifier le renommage', operationHref('closing', row.run_id))
  }
  if (row.diagnosis?.id === 'DUP') return row.diagnosis.conflicting_ids
    ? todo('Revue humaine requise', 'Examiner le conflit')
    : todo('Copies exactes détectées', 'Vérifier le correctif')
  return todo('Diagnostic disponible', 'Ouvrir le diagnostic')
}

export function inboxItems(rows: Execution[], activeSandboxes: ActiveSandbox[] = []) {
  const origins = new Set(rows.filter(row => row.source === 'pipeline' && (row.diagnosis?.id === 'R1' || row.diagnosis?.id === 'DUP')).map(row => row.run_id))
  const recoveries = new Set(rows.filter(row => row.source === 'sandbox' && row.recovery && origins.has(sandboxOrigin(row) ?? ''))
    .map(row => row.recovery?.run_id))
  const activeByOrigin = new Map(activeSandboxes.map(run => [run.source_run_id, run]))
  return rows.filter(row => row.diagnosis && row.source !== 'demo' &&
    !(row.source === 'recovery' && recoveries.has(row.run_id)))
    .map(row => incidentAction(row, rows, activeByOrigin.get(row.run_id)))
    .sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0))
}
