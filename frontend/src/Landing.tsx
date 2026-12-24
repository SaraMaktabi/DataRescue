import '@fontsource-variable/manrope/wght.css'
import { useEffect, useState, type CSSProperties } from 'react'
import Brand, { brandName } from './Brand'
import PipelineFlow from './PipelineFlow'
import AlertTransition from './AlertTransition'
import LandingSections, { LandingFooter } from './LandingSections'
import { ThemeToggle } from './theme'
import { isCompletedRecovery, loadExecutions, number, type Execution } from './airflow'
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

function useCountUp(target: number | null) {
  const [value, setValue] = useState(0)
  useEffect(() => {
    if (target === null) return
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

function Stat({ value, label }: { value: number | null; label: string }) {
  const shown = useCountUp(value)
  return <div className="live-stat"><strong>{value === null ? '—' : number.format(shown)}</strong><span>{label}</span></div>
}

function LiveStats({ rows, status }: { rows: Execution[]; status: ApiStatus }) {
  const ready = status === 'online'
  const silver = rows.filter(row => row.source === 'pipeline' && row.task_id === 'silver_clean' && row.result)
  return <section className="live-stats" aria-label="Activité enregistrée">
    <p className="live-stats-label"><span className="landing-live" data-status={status} aria-hidden="true" />
      {status === 'online' ? 'Données Airflow enregistrées' : status === 'loading' ? 'Chargement des données…' : 'Données indisponibles'}</p>
    <Stat value={ready ? rows.length : null} label="exécutions suivies" />
    <Stat value={ready ? silver.length : null} label="contrôles Silver" />
    <Stat value={ready ? rows.filter(row => row.diagnosis).length : null} label="incidents diagnostiqués" />
    <Stat value={ready ? rows.filter(isCompletedRecovery).length : null} label="reprises terminées" />
  </section>
}

export type ApiStatus = 'loading' | 'online' | 'offline'

export default function Landing() {
  const [rows, setRows] = useState<Execution[]>([])
  const [status, setStatus] = useState<ApiStatus>('loading')
  useEffect(() => {
    const request = new AbortController()
    loadExecutions(request.signal)
      .then(executions => { setRows(executions); setStatus('online') })
      .catch(() => { if (!request.signal.aborted) setStatus('offline') })
    return () => request.abort()
  }, [])

  return <div className="landing">
    <header className="landing-header">
      <a className="landing-brand" href="#accueil" aria-label={`${brandName}, accueil`}><Brand size={28} /></a>
      <nav className="landing-links" aria-label="Navigation principale">
        <a className="landing-nav" href="#pipeline">Pipeline</a>
        <a className="landing-nav" href="#alertes">Alertes</a>
        <a className="landing-nav" href="#reprise">Reprise</a>
        <a className="landing-nav" href="#agents">Agents IA</a>
      </nav>
      <div className="landing-header-actions">
        <ThemeToggle />
        <a className="landing-action" href="#supervision">Tableau de bord <span aria-hidden="true">↗</span></a>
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
            <a className="landing-action" href="#supervision">Accéder au tableau de bord <span aria-hidden="true">→</span></a>
            <a className="landing-action landing-action-ghost" href="#pipeline">Explorer le pipeline <span aria-hidden="true">↓</span></a>
          </div>
        </div>
      </section>
      <div className="capability-ticker" aria-label="Fonctionnalités">
        <ul>{[...capabilities, ...capabilities].map((item, index) =>
          <li key={index} aria-hidden={index >= capabilities.length}>{item}</li>)}</ul>
      </div>
      <LayerWindow />
      <LiveStats rows={rows} status={status} />
      <AlertTransition />
      <LandingSections />
    </main>
    <LandingFooter status={status} />
  </div>
}
