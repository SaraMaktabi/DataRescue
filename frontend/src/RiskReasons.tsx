import type { Execution } from './airflow'

export default function RiskReasons({ prediction }: { prediction: Execution['prediction'] }) {
  if (!prediction?.proposed_action) return null
  const reasons = prediction.reasons ?? []
  return <div className="risk-reasons">
    {reasons.length > 0 && <>
      <h4>Pourquoi ce risque</h4>
      <ul>{reasons.map(reason => <li key={reason.id}>
        <span>{reason.text}</span>
        {reason.share !== null && <>
          <small>{Math.round(reason.share * 100)} % de la hausse du score</small>
          <i aria-hidden="true"><b style={{ width: `${reason.share * 100}%` }} /></i>
        </>}
      </li>)}</ul>
    </>}
    <h4>Action proposée</h4>
    <p>{prediction.proposed_action}</p>
  </div>
}
