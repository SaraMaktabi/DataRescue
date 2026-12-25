import { apiFetch, useRights } from './auth'
import { useEffect, useState } from 'react'
import { RecoveryApproval } from './AirflowExecutions'
import SandboxLaunch from './SandboxLaunch'
import { airflowPost, number, operationHref, recoveryLabels, type Execution } from './airflow'
import { incidentWorkflow } from './incidentWorkflow'

type AgentResult = {
  dag_id: string
  run_id: string
  task_id: string
  analyzed_at: string
  model: string
  diagnosis: {
    cause: string
    confidence: number
    evidence: string[]
    recommended_action: string
    suggested_solution?: string
    requires_human_review: boolean
  }
  supervisor: { decision: 'recovery' | 'human_review'; action_compatible?: boolean; reason: string }
  recovery: null | {
    action: string
    parameters: Record<string, string>
    reason: string
    requires_sandbox: true
    requires_human_approval: true
  }
}

export default function IncidentAgent({ origin, rows, onRefresh, unknown = false }: {
  origin: Execution; rows: Execution[]; onRefresh: () => void; unknown?: boolean
}) {
  const { operate } = useRights()
  const [agentResult, setAgentResult] = useState<AgentResult | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [analysisLoading, setAnalysisLoading] = useState(unknown)
  const [error, setError] = useState('')
  const [sandboxId, setSandboxId] = useState('')
  const [submitted, setSubmitted] = useState('')
  const unknownIncident = unknown
  const duplicate = origin.diagnosis?.id === 'DUP' ? origin.diagnosis : null
  const deterministicCandidates = !unknownIncident && origin.diagnosis?.id === 'R1'
    ? origin.diagnosis.suggested_amount_columns ?? origin.diagnosis.amount_candidates ?? [] : []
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
        const response = await apiFetch('/api/airflow/sandboxes/active', { signal: request.signal })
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
    if (!unknownIncident) return
    const request = new AbortController()
    const params = new URLSearchParams({ dag_id: origin.dag_id, run_id: origin.run_id, task_id: origin.task_id })
    async function loadAnalysis() {
      try {
        const response = await apiFetch(`/api/airflow/incidents/agents?${params}`, { signal: request.signal })
        if (response.ok && !request.signal.aborted) setAgentResult(await response.json() as AgentResult)
        else if (!response.ok && response.status !== 404 && !request.signal.aborted) setError('Analyse persistée indisponible.')
      } catch {
        if (!request.signal.aborted) setError('Analyse persistée indisponible.')
      } finally {
        if (!request.signal.aborted) setAnalysisLoading(false)
      }
    }
    void loadAnalysis()
    return () => request.abort()
  }, [origin.dag_id, origin.run_id, origin.task_id, unknownIncident])

  useEffect(() => {
    if (!waitingSandbox && !waitingRecovery) return
    const timer = setInterval(onRefresh, 5000)
    return () => clearInterval(timer)
  }, [waitingSandbox, waitingRecovery, onRefresh])

  async function analyze() {
    if (analyzing) return
    setAnalyzing(true)
    setError('')
    setAgentResult(null)
    try {
      setAgentResult(await airflowPost<AgentResult>('incidents/agents', {
        dag_id: origin.dag_id, run_id: origin.run_id, task_id: origin.task_id,
      }))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Analyse indisponible.')
    } finally {
      setAnalyzing(false)
    }
  }

  return <section id="repair-options" tabIndex={-1} className="panel dossier-section dossier-agent" aria-labelledby="incident-agent-title">
    <header>
      <div><h3 id="incident-agent-title">{unknownIncident ? 'Incident non couvert par les règles'
        : duplicate ? 'Vérifier les transactions en double' : 'Vérifier le correctif'}</h3>
        <p>{unknownIncident ? 'Aucune règle DataRescue connue ne correspond à cet incident.'
          : 'Le diagnostic déterministe existant guide la validation sur une copie des données.'}</p></div>
      {operate && unknownIncident && !analysisLoading && !agentResult && <button className="button button-primary" type="button" onClick={() => void analyze()}
        disabled={analyzing || waitingSandbox || waitingRecovery}>{analyzing ? 'Analyse en cours…' : 'Analyser avec les agents'}</button>}
    </header>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {!unknownIncident && <div className="agent-facts" role="status">
      {duplicate ? <>
        <div><strong>{number.format(duplicate.duplicate_ids)}</strong><span>identifiant{duplicate.duplicate_ids > 1 ? 's' : ''} répété{duplicate.duplicate_ids > 1 ? 's' : ''}</span></div>
        <div data-tone={duplicate.conflicting_ids ? 'alert' : 'ok'}><strong>{number.format(duplicate.conflicting_ids)}</strong>
          <span>{duplicate.conflicting_ids ? 'avec des données différentes' : 'conflit · simples copies'}</span></div>
      </> : <>
        <div data-tone="alert"><span>Colonne manquante</span><code>{origin.diagnosis?.id === 'R1' ? origin.diagnosis.missing_columns.join(', ') : '—'}</code></div>
        <span className="agent-facts-arrow" aria-hidden="true">→</span>
        <div data-tone="ok"><span>Colonne candidate</span><code>{deterministicCandidates.join(', ') || 'Aucune'}</code></div>
      </>}
    </div>}
    {unknownIncident && agentResult && <div className="agent-evidence" role="status">
      <small>Modèle Ollama · {agentResult.model}</small>
      <small>Analyse effectuée le {new Date(agentResult.analyzed_at).toLocaleString('fr-FR')}</small>
      <div><h4>Diagnosis Agent</h4>
        <p><strong>Cause :</strong> {agentResult.diagnosis.cause}</p>
        <p><strong>Confiance :</strong> {Math.round(agentResult.diagnosis.confidence * 100)} %</p>
        <p><strong>Preuves :</strong></p>
        <ul>{agentResult.diagnosis.evidence.map((item, index) => <li key={index}>{item}</li>)}</ul>
        <p><strong>Action recommandée :</strong> <code>{agentResult.diagnosis.recommended_action}</code></p>
        <p><strong>Solution proposée :</strong> {agentResult.diagnosis.suggested_solution || 'Aucune solution proposée.'}</p>
      </div>
      <div><h4>Supervisor Agent</h4>
        <p><strong>Décision :</strong> {agentResult.supervisor.decision === 'recovery' ? 'Recovery' : 'Human review'}</p>
        <p><strong>Action compatible :</strong> {agentResult.supervisor.action_compatible === true ? 'Oui' : 'Non'}</p>
        <p><strong>Raison :</strong> {agentResult.supervisor.reason}</p>
      </div>
      {agentResult.supervisor.decision === 'human_review' && <p className="notice notice-error"><strong>Intervention humaine requise.</strong></p>}
      {agentResult.recovery && <div><h4>Recovery Agent</h4>
        <p><strong>Action :</strong> <code>{agentResult.recovery.action}</code></p>
        {Object.entries(agentResult.recovery.parameters).map(([key, value]) => <p key={key}><strong>{key} :</strong> <code>{value}</code></p>)}
        <p><strong>Raison :</strong> {agentResult.recovery.reason}</p>
        <p><strong>Sandbox :</strong> Obligatoire</p>
        <p><strong>Approbation humaine :</strong> Obligatoire</p>
        <p><strong>Plan proposé par l’agent. Validation humaine requise avant toute action.</strong></p>
      </div>}
    </div>}
    {waitingSandbox && <p role="status">Validation en bac à sable en cours… <a className="text-link" href={operationHref('sandbox', sandboxId)}>Suivre l’exécution →</a></p>}
    {latestFailure && <p className="notice notice-error" role="status">Validation refusée. {latestFailure.message}</p>}
    {!unknownIncident && !waitingSandbox && !evidence && !sandboxId && !latestFailure && (duplicate || deterministicCandidates.length > 0) &&
      <SandboxLaunch key={JSON.stringify(deterministicCandidates)} sourceRunId={origin.run_id}
        candidates={deterministicCandidates}
        suggestions={deterministicCandidates}
        deduplicate={!!duplicate}
        onLaunched={runId => { setSandboxId(runId); onRefresh() }} />}
    {evidence && sandbox && <div className="agent-result">
      <ol className="agent-checks">
        <li data-tone="ok"><span aria-hidden="true">✓</span><div><strong>Correctif validé en bac à sable</strong>
          <p>{number.format(evidence.validated_rows)} lignes sur {number.format(evidence.input_rows)}
            {' · '}{evidence.repair_kind === 'deduplicate' ? `${evidence.removed_rows} copie(s) retirée(s)`
              : <><code>{evidence.source_column}</code> → <code>{evidence.target_column}</code></>}</p></div></li>
        {recovery?.status === 'completed' && <li data-tone="ok"><span aria-hidden="true">✓</span><div><strong>Totaux équilibrés (R7)</strong>
          <p>La clôture est autorisée, les rapports Gold sont disponibles.</p></div></li>}
        {recovery?.status === 'refused' && <li data-tone="alert"><span aria-hidden="true">✕</span><div><strong>Écart de totaux détecté (R7)</strong>
          <p>La reprise est bloquée et exige une revue humaine.</p></div></li>}
      </ol>
      {waitingRecovery && <p role="status">{recovery ? recoveryLabels[recovery.status] : 'Reprise envoyée à Airflow'}…</p>}
      {!recovery && !sandbox.launched_by && <>
        <p className="role-note">L’auteur de ce test est inconnu. Relance-le pour pouvoir approuver la reprise.</p>
        <SandboxLaunch sourceRunId={origin.run_id} candidates={deterministicCandidates} suggestions={deterministicCandidates}
          deduplicate={!!duplicate} onLaunched={runId => { setSandboxId(runId); onRefresh() }} />
      </>}
      <RecoveryApproval row={sandbox} onRefresh={onRefresh} onSubmitted={setSubmitted} />
    </div>}
  </section>
}
