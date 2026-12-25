import { apiFetch } from './auth'
export const sourceNames = {
  pipeline: 'Clôture bancaire', sandbox: 'Bac à sable', recovery: 'Reprise ciblée', demo: 'Démonstration',
}

export type Source = keyof typeof sourceNames
export type RunKind = 'closing' | 'sandbox' | 'recovery'
export type StatusFilter = 'failed' | 'success' | 'approval' | 'refused' | 'completed'

export type Recovery = {
  run_id: string
  sandbox_run_id: string
  approved_by: string
  approved_at: string
  status: 'approved' | 'submitted' | 'prepared' | 'completed' | 'refused' | 'failed'
  backup_created: boolean
}

export type DailyGap = {
  date: string | null; total_debits: number; total_credits: number; difference: number
  lost_transactions?: number; lost_amount?: number
}

export type Diagnosis = {
  label: string
  probable_cause: string
  proposed_action: string
  validation: string
} & ({
  id: 'R1'
  missing_columns: string[]
  expected_columns: string[]
  observed_columns: string[]
  amount_candidates?: string[]
  suggested_amount_columns?: string[]
} | {
  id: 'DUP'
  duplicate_ids: number
  conflicting_ids: number
} | {
  id: 'R3'
  reason: 'missing' | 'empty'
  source: string
} | {
  id: 'R6'
  rows: number
  unreadable: number
} | {
  id: 'R4'
  peak_mb: number | null
  budget_mb: number | null
  lead_seconds: number | null
} | {
  id: 'R7'
  days: number
  non_reconciled: number
  examples: DailyGap[]
  recovery_allowed: false
  escalation: 'human_review_required'
} | {
  id: 'UNKNOWN'
  label: string
  probable_cause: string
  proposed_action: string
  validation: string
})

export type AssignmentRequest = { assignee: string; author: string; created_at: string }

export type IncidentDecision = {
  outcome: 'resolved' | 'rejected'; author: string; reason: string; created_at: string
}
export const decisionLabels: Record<IncidentDecision['outcome'], string> = { resolved: 'Résolu', rejected: 'Rejeté' }

export type Execution = {
  dag_id: string
  run_id: string
  task_id: string
  source: Source
  validation_scenario: keyof typeof scenarioNames | null
  prediction: null | {
    scored_at: string
    status: 'scored' | 'unavailable'
    failure_score: number | null
    threshold: number | null
    alert: boolean | null
    reasons?: { id: string; text: string; share: number | null }[]
    proposed_action?: string | null
    memory?: null | {
      score: number; threshold: number; alert: boolean; input_rows: number
      file_size_mb: number; budget_mb: number; simulated: boolean; min_action_seconds: number
    }
  }
  result: null | {
    collected_at: string
    started_at?: string | null
    ended_at?: string | null
    source_run_id?: string | null
    status: 'success' | 'failed'
    log_url: string | null
    error: { message: string } | null
    sandbox_validation: null | {
      source_run_id: string
      source_column: string | null
      target_column: string | null
      bronze_version: number
      input_rows: number
      validated_rows: number
      duplicates: number
      critical_nulls: number
      repair_kind?: 'rename' | 'deduplicate'
      removed_rows?: number
    }
  }
  diagnosis: Diagnosis | null
  recovery?: Recovery | null
  assignee?: string | null
  assignment_request?: AssignmentRequest | null
  decision?: IncidentDecision | null
  launched_by?: string | null
}

export const taskNames: Record<string, string> = {
  extract_transactions: 'Vérification de la source',
  bronze_ingest: 'Ingestion des transactions',
  predict_silver_failure: 'Prévision du risque Silver',
  silver_clean: 'Nettoyage Silver',
  quality_check_transactions: 'Contrôles qualité',
  continue_to_gold: 'Autorisation de passage à Gold',
  gold_daily_account_summary: 'Agrégats des comptes',
  gold_daily_merchant_summary: 'Agrégats des marchands',
  gold_reconciliation_check: 'Réconciliation Gold',
  lineage_update: 'Mise à jour du lignage',
  report_export: 'Export des rapports',
  check_recovery_allowed: 'Contrôle de clôture',
  prepare_recovery: 'Contrôle avant reprise',
  validate_schema_repair: 'Validation du correctif',
  notify_completion: 'Fin de la clôture',
  silver_schema_demo: 'Contrôle du schéma Silver',
}

export const scenarioNames = {
  nominal: 'Validation · cas normal',
  missing_amount: 'Validation · colonne renommée',
  full_gold: 'Validation · clôture jusqu’à Gold',
  gold_balanced: 'Validation · clôture équilibrée',
  gold_mismatch: 'Validation · clôture avec écart',
  schema_recovery: 'Correctif approuvé',
  imported_csv: 'Clôture sur CSV importé',
  memory_pressure: 'Pression mémoire simulée',
  memory_safe: 'Budget mémoire suffisant',
}

export const recoveryLabels: Record<Recovery['status'], string> = {
  approved: 'Approuvée · en attente d’envoi',
  submitted: 'Envoyée à Airflow',
  prepared: 'Sauvegarde vérifiée · traitement en cours',
  completed: 'Reprise terminée',
  refused: 'Reprise refusée · R7',
  failed: 'Échec de la reprise',
}

export const date = new Intl.DateTimeFormat('fr-FR', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Casablanca',
})
export const score = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
export const amount = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const number = new Intl.NumberFormat('fr-FR')

export const gapDate = (gap: DailyGap) => gap.date?.split('-').reverse().join('/') ?? 'Sans date'

/** Une perte entre la source et Gold prime sur l’écart débits/crédits. */
export function gapDetails(gap: DailyGap) {
  return gap.lost_transactions || gap.lost_amount
    ? { detail: `${number.format(gap.lost_transactions ?? 0)} transaction(s) absente(s) de Gold`, value: gap.lost_amount ?? 0 }
    : { detail: `Débits ${amount.format(gap.total_debits)} · Crédits ${amount.format(gap.total_credits)}`, value: gap.difference }
}

export function executionKey(row: Execution) {
  return JSON.stringify([row.dag_id, row.run_id, row.task_id])
}

export function operationHref(kind: RunKind, runId: string) {
  return `#atelier-cloture?${new URLSearchParams({ kind, run: runId })}`
}

export function incidentHref(row: Execution) {
  return `#incidents?${new URLSearchParams({ incident: executionKey(row) })}`
}

export function sandboxOrigin(row: Execution) {
  return row.result?.sandbox_validation?.source_run_id ?? row.result?.source_run_id
}

export function operationKind(source: Source): RunKind | null {
  return source === 'pipeline' ? 'closing' : source === 'demo' ? null : source
}

export async function loadExecutions(signal: AbortSignal): Promise<Execution[]> {
  const response = await apiFetch('/api/airflow/executions', { signal })
  if (!response.ok) throw new Error('Airflow indisponible.')
  const data: { executions: Execution[] } = await response.json()
  // Predictions can arrive before Airflow has collected the result and its log link.
  return data.executions.filter(row => row.prediction || row.result?.log_url || row.diagnosis?.id === 'UNKNOWN')
}

export async function airflowPost<T = { run_id: string }>(path: string, body: object): Promise<T> {
  const response = await apiFetch(`/api/airflow/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new Error(typeof data?.detail === 'string' ? data.detail : 'La demande a échoué.')
  return data
}

export function executionsHref(
  { source, status, row, query }: { source?: Source; status?: StatusFilter; row?: Execution; query?: string } = {},
) {
  const params = new URLSearchParams()
  const selectedSource = source ?? row?.source
  if (selectedSource) params.set('source', selectedSource)
  if (status) params.set('status', status)
  if (row) params.set('execution', executionKey(row))
  if (query) params.set('q', query)
  return params.size ? `#airflow?${params}` : '#airflow'
}

export function recordedAt(row: Execution) {
  return row.result?.collected_at ?? row.prediction?.scored_at
}

export function approvalCandidates(rows: Execution[]) {
  const seen = new Set<string>()
  const closed = new Set(rows.filter(row => row.source === 'pipeline' && row.decision).map(row => row.run_id))
  return rows.filter(row => {
    const validation = row.result?.sandbox_validation
    if (row.source !== 'sandbox' || !validation || row.result?.status !== 'success' || row.recovery
      || closed.has(validation.source_run_id)) return false
    const key = JSON.stringify([validation.source_run_id, validation.bronze_version])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function isCompletedRecovery(row: Execution) {
  return row.source === 'recovery' && row.task_id === 'notify_completion' && row.result?.status === 'success'
}

export function executionStatus(row: Execution) {
  if (row.diagnosis?.id === 'R7') return { label: 'Reprise refusée', tone: 'rose' }
  if (row.result?.status === 'failed') return { label: 'Échec', tone: 'rose' }
  if (isCompletedRecovery(row)) return { label: 'Reprise terminée', tone: 'mint' }
  if (row.result?.sandbox_validation) return { label: 'Correctif validé', tone: 'mint' }
  if (row.result?.status === 'success') return { label: row.task_id === 'prepare_recovery' ? 'Sauvegarde vérifiée' : 'Réussite', tone: 'mint' }
  return { label: 'Résultat à collecter', tone: 'neutral' }
}

export const decisionLabel = (alert: boolean | null) =>
  alert === null ? 'Décision indisponible' : alert ? 'Alerte émise' : 'Aucune alerte'

export function airflowUrl(path: string, logUrl?: string | null) {
  return new URL(path, logUrl ?? 'http://localhost:8080').href
}
