import { useEffect, useState } from 'react'
import { RecoveryApproval } from './AirflowExecutions'
import SandboxLaunch from './SandboxLaunch'
import { airflowPost, number, operationHref, recoveryLabels, type Execution } from './airflow'
import { incidentWorkflow } from './incidentWorkflow'

type Plan = {
  decision: 'sandbox' | 'clarify' | 'insufficient' | 'review'
  source_column: string | null
  target_column: string
  candidates: string[]
  recognized_columns: string[]
  missing_columns: string[]
  model: string | null
}

export default function IncidentAgent({ origin, rows, onRefresh }: {
  origin: Execution; rows: Execution[]; onRefresh: () => void
}) {
  const [plan, setPlan] = useState<Plan | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [error, setError] = useState('')
  const [sandboxId, setSandboxId] = useState('')
  const [submitted, setSubmitted] = useState('')
  const duplicate = origin.diagnosis?.id === 'DUP' ? origin.diagnosis : null
  const workflow = incidentWorkflow(origin, rows)
  const sandbox = sandboxId ? workflow.attempts.find(row => row.run_id === sandboxId) : workflow.sandbox
  const evidence = sandbox?.result?.sandbox_validation
  const recovery = sandbox?.recovery
  const waitingSandbox = Boolean(sandboxId && !sandbox?.result)
  const waitingRecovery = Boolean(submitted && !recovery) ||
    recovery?.status === 'submitted' || recovery?.status === 'prepared'
  const latestFailure = sandboxId ? sandbox?.result?.error : !sandbox ? workflow.attempts[0]?.result?.error : null

  useEffect(() => {
    const request = new AbortController()
    async function loadActiveSandbox() {
      try {
        const response = await fetch('/api/airflow/sandboxes/active', { signal: request.signal })
        if (!response.ok) return
        const data: { runs: { run_id: string; source_run_id: string }[] } = await response.json()
        const active = data.runs.find(run => run.source_run_id === origin.run_id)
        if (active && !request.signal.aborted) setSandboxId(current => current || active.run_id)
      } catch {
        // The dossier can still display its recorded analyses and validations.
      }
    }
    void loadActiveSandbox()
    return () => request.abort()
  }, [origin.run_id])

  useEffect(() => {
    if (!waitingSandbox && !waitingRecovery) return
    const timer = setInterval(onRefresh, 5000)
    return () => clearInterval(timer)
  }, [waitingSandbox, waitingRecovery, onRefresh])

  async function analyze() {
    if (analyzing) return
    setAnalyzing(true)
    setError('')
    setPlan(null)
    try {
      setPlan(await airflowPost<Plan>('incidents/agent', {
        source_run_id: origin.run_id, repair_kind: duplicate ? 'deduplicate' : 'rename',
      }))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Analyse indisponible.')
    } finally {
      setAnalyzing(false)
    }
  }

  return <section id="repair-options" tabIndex={-1} className="panel dossier-section dossier-agent" aria-labelledby="incident-agent-title">
    <header>
      <div><h3 id="incident-agent-title">{duplicate ? 'Vérifier les transactions en double' : 'Vérifier le correctif'}</h3>
        <p>L’agent de diagnostic examine les indices et propose un test sur une copie.</p></div>
      <button className="button button-primary" type="button" onClick={() => void analyze()}
        disabled={analyzing || waitingSandbox || waitingRecovery}>{analyzing ? 'Analyse en cours…' : 'Analyser avec l’agent'}</button>
    </header>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {plan && <div className="agent-evidence" role="status">
      {duplicate ? <p>{duplicate.duplicate_ids} identifiants répétés · {duplicate.conflicting_ids} conflictuels</p> : <>
        <p>Colonne manquante · <code>{plan.missing_columns.join(', ')}</code></p>
        <p>Colonnes candidates observées · <code>{plan.candidates.join(', ') || 'Aucune'}</code></p>
      </>}
      {plan.decision === 'sandbox' && <p><strong>Proposition</strong> · {duplicate
        ? 'Retirer les copies exactes et conserver une seule ligne par transaction'
        : <><code>{plan.source_column}</code> → <code>{plan.target_column}</code></>}</p>}
      {plan.decision === 'review' && <p><strong>Revue humaine requise.</strong> Un même identifiant désigne plusieurs transactions différentes.</p>}
      {plan.decision === 'clarify' && <p><strong>Ton choix est nécessaire.</strong> Plusieurs noms de montant sont plausibles.</p>}
      {plan.decision === 'insufficient' && <p><strong>Preuves insuffisantes.</strong> Vérifie le contrat de données avant de choisir un correctif.</p>}
      <small>{plan.model ? `Modèle Ollama · ${plan.model}` : 'Décision fondée sur les contrôles de schéma'}</small>
    </div>}
    {waitingSandbox && <p role="status">Validation en bac à sable en cours… <a className="text-link" href={operationHref('sandbox', sandboxId)}>Suivre l’exécution →</a></p>}
    {latestFailure && <p className="notice notice-error" role="status">Validation refusée. {latestFailure.message}</p>}
    {plan && (plan.decision === 'sandbox' || plan.decision === 'clarify') && !waitingSandbox && !evidence && !sandboxId && !latestFailure &&
      <SandboxLaunch key={JSON.stringify(plan)} sourceRunId={origin.run_id} candidates={plan.recognized_columns ?? []}
        suggestions={plan.source_column ? [plan.source_column] : plan.recognized_columns ?? []} deduplicate={!!duplicate}
        onLaunched={runId => { setSandboxId(runId); onRefresh() }} />}
    {evidence && sandbox && <div className="agent-result">
      <p><strong>Correctif validé.</strong> {number.format(evidence.validated_rows)} lignes sur {number.format(evidence.input_rows)}
        {' · '}{evidence.repair_kind === 'deduplicate' ? `${evidence.removed_rows} copie(s) retirée(s)`
          : <><code>{evidence.source_column}</code> → <code>{evidence.target_column}</code></>}</p>
      {recovery?.status === 'completed' && <p>R7 a autorisé la clôture. Les rapports Gold sont disponibles.</p>}
      {recovery?.status === 'refused' && <p>R7 a détecté un écart. La reprise exige une revue humaine.</p>}
      {waitingRecovery && <p role="status">{recovery ? recoveryLabels[recovery.status] : 'Reprise envoyée à Airflow'}…</p>}
      <RecoveryApproval row={sandbox} onRefresh={onRefresh} onSubmitted={setSubmitted} />
    </div>}
  </section>
}
