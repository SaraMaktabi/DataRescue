import { amount, date, score, type Execution } from './airflow'

export default function MemoryForecast({ row }: { row: Execution }) {
  const memory = row.prediction?.memory
  if (!memory || !row.prediction) return null
  const lead = row.diagnosis?.id === 'MEM' ? row.diagnosis.lead_seconds : null
  return <section className="panel dossier-section studio-panel">
    <h3>Prévision mémoire · simulation</h3>
    <p><strong>{memory.alert ? 'Alerte avant Silver' : 'Aucune alerte mémoire'}</strong>
      {' · '}score {score.format(memory.score)} · seuil {score.format(memory.threshold)}</p>
    <p>{memory.input_rows} lignes · {amount.format(memory.file_size_mb)} Mo · budget simulé de {memory.budget_mb} Mio</p>
    <p>Score enregistré le {date.format(new Date(row.prediction.scored_at))}</p>
    {lead !== null && <p><strong>{amount.format(lead)} s d’avance</strong> avant l’échec simulé
      {' · '}{lead >= memory.min_action_seconds ? 'fenêtre de démo atteinte' : 'fenêtre de démo insuffisante'} ({memory.min_action_seconds} s).</p>}
    {memory.alert && <a className="text-link" href="#atelier-cloture?scenario=memory_safe">Essayer un budget suffisant →</a>}
  </section>
}
