import '@fontsource-variable/manrope/wght.css'
import { useEffect, useState, type CSSProperties } from 'react'
import Brand, { brandName } from './Brand'
import PipelineFlow from './PipelineFlow'
import AlertTransition from './AlertTransition'
import LandingSections, { LandingFooter } from './LandingSections'
import { ThemeToggle } from './theme'
import { isCompletedRecovery, loadExecutions, number, type Execution } from './airflow'
import { apiJson, type User } from './auth'
import './landing.css'

const capabilities = ['Ingestion Bronze', 'Contrôles qualité Silver', 'Score de risque', 'Diagnostic par règles',
  'Agents IA encadrés', 'Bac à sable', 'Approbation humaine', 'Rapports Gold', 'Passation d’équipe']

const layers = {
  bronze: { label: 'Bronze', detail: 'Les transactions brutes sont ingérées et versionnées en tables Delta.' },
  silver: { label: 'Silver', detail: 'Le schéma et la qualité sont contrôlés. Le prédicteur estime le risque de panne avant le nettoyage.' },
  gold: { label: 'Gold', detail: 'Les rapports par compte et par marchand sont publiés après le contrôle des débits et des crédits.' },
}
type Layer = keyof typeof layers
const fanCards = 13

function LayerWindow() {
  const [layer, setLayer] = useState<Layer | null>(null)
  return <section className="layer-window" id="pipeline" aria-labelledby="pipeline-feature-title" data-layer={layer ?? 'all'}>
    <div className="layer-window-bar" aria-hidden="true"><span><i /><i /><i /></span><b>✦</b></div>
    <div className="layer-window-copy">
      <h2 id="pipeline-feature-title">De la donnée<br />brute<br /><span>à l’alerte.</span></h2>
      <p>La clôture bancaire ingère les données, les transforme et contrôle les résultats. Le prédicteur estime le risque de panne pour chaque tâche.</p>
      <div className="layer-tabs" role="group" aria-label="Couches du pipeline">
        {(Object.keys(layers) as Layer[]).map(key => <button key={key} type="button" aria-pressed={layer === key}
          onClick={() => setLayer(current => current === key ? null : key)}>{layers[key].label}</button>)}
      </div>
      <p className="layer-detail" aria-live="polite">{layer ? layers[layer].detail : 'Choisissez une couche pour la découvrir.'}</p>
    </div>
    <div className="signal-fan" aria-hidden="true">
      {Array.from({ length: fanCards }, (_, index) => <span key={index}
        style={{ '--angle': `${-78 + index * (186 / (fanCards - 1))}deg`, '--i': index } as CSSProperties} />)}
    </div>
  </section>
}

function useCountUp(target: number) {
  const [value, setValue] = useState(0)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setValue(target); return }
    let frame = 0
    const start = performance.now()
    const tick = (now: number) => {
      const progress = Math.min((now - start) / 1200, 1)
      setValue(Math.round(target * (1 - (1 - progress) ** 3)))
      if (progress < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [target])
  return value
}

function Stat({ value, label }: { value: number; label: string }) {
  const shown = useCountUp(value)
  return <div className="live-stat"><strong>{number.format(shown)}</strong><span>{label}</span></div>
}

function LiveStats({ rows }: { rows: Execution[] }) {
  const silver = rows.filter(row => row.source === 'pipeline' && row.task_id === 'silver_clean' && row.result)
  return <section className="live-stats" aria-label="Activité enregistrée">
    <p className="live-stats-label"><span className="landing-live" data-status="online" aria-hidden="true" />
      Données Airflow enregistrées</p>
    <Stat value={rows.length} label="exécutions suivies" />
    <Stat value={silver.length} label="contrôles Silver" />
    <Stat value={rows.filter(row => row.diagnosis).length} label="incidents diagnostiqués" />
    <Stat value={rows.filter(isCompletedRecovery).length} label="reprises terminées" />
  </section>
}

export type ApiStatus = 'loading' | 'online' | 'offline'

/** Page publique : identique pour tous. Seuls les chiffres Airflow demandent une session. */
export default function Landing() {
  const [rows, setRows] = useState<Execution[] | null>(null)
  const [status, setStatus] = useState<ApiStatus>('loading')
  useEffect(() => {
    const request = new AbortController()
    async function load() {
      try {
        const { user } = await apiJson<{ user: User | null }>('/api/auth/me')
        if (request.signal.aborted) return
        setStatus('online')
        if (!user) return
      } catch {
        if (!request.signal.aborted) setStatus('offline')
        return
      }
      const executions = await loadExecutions(request.signal).catch(() => null)
      if (!request.signal.aborted) setRows(executions)
    }
    void load()
    return () => request.abort()
  }, [])

  return <div className="landing">
    <header className="landing-header">
      <a className="landing-brand" href="#accueil" aria-label={`${brandName}, accueil`}><Brand size={28} /></a>
      <div className="landing-header-actions">
        <ThemeToggle />
        <a className="landing-action" href="#connexion">Se connecter <span aria-hidden="true">→</span></a>
      </div>
    </header>
    <main className="landing-main">
      <section className="landing-hero" aria-labelledby="landing-title">
        <PipelineFlow />
        <div className="landing-copy">
          <p className="landing-kicker">Supervision des pipelines de données</p>
          <h1 id="landing-title">Suivez vos pipelines.<br /><span>Anticipez les pannes.</span></h1>
          <p className="landing-summary">Explorez les alertes de la clôture bancaire, comprenez les facteurs de risque et comparez les prédictions aux résultats Airflow.</p>
          <div className="landing-actions">
            <a className="landing-action" href="#connexion">Se connecter <span aria-hidden="true">→</span></a>
            <a className="landing-action landing-action-ghost" href="#pipeline">Explorer le pipeline <span aria-hidden="true">↓</span></a>
          </div>
        </div>
      </section>
      <div className="capability-ticker" aria-label="Fonctionnalités">
        <ul>{[...capabilities, ...capabilities].map((item, index) =>
          <li key={index} aria-hidden={index >= capabilities.length}>{item}</li>)}</ul>
      </div>
      <LayerWindow />
      {rows && <LiveStats rows={rows} />}
      <AlertTransition />
      <LandingSections />
    </main>
    <LandingFooter status={status} />
  </div>
}
