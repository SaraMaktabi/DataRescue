import { sandboxOrigin, type Execution } from './airflow'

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
