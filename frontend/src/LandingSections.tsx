import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import Brand, { brandName } from './Brand'
import './landing-sections.css'

const recoverySteps: { title: string; detail: string; tag: string; preview: ReactNode }[] = [
  {
    title: 'Comprendre l’incident',
    detail: 'Le dossier rassemble la cause signalée, les preuves collectées et le score de risque.',
    tag: 'Diagnostic',
    preview: <>
      <div className="demo-row"><span className="demo-chip demo-chip-alert">R1</span><strong>Colonne de montant manquante</strong></div>
      <p className="demo-meta">Silver · silver_clean · score de risque 0,82</p>
      <ul className="demo-evidence">
        <li><span>Attendue</span><code>amount</code></li>
        <li><span>Observée</span><code>transaction_amount</code></li>
        <li><span>Proposition</span><code>transaction_amount → amount</code></li>
      </ul>
    </>,
  },
  {
    title: 'Tester le correctif',
    detail: 'Le correctif est appliqué sur une copie des données avant toute reprise.',
    tag: 'Bac à sable',
    preview: <>
      <div className="demo-row"><span className="demo-chip">Copie</span><strong>Validation en bac à sable</strong></div>
      <div className="demo-progress" role="img" aria-label="4 lignes validées sur 4"><span /></div>
      <p className="demo-meta">4 / 4 lignes validées</p>
      <ul className="demo-checks">
        <li>Schéma conforme</li><li>0 doublon</li><li>0 valeur critique manquante</li>
      </ul>
    </>,
  },
  {
    title: 'Approuver la reprise',
    detail: 'Une personne examine le test et décide de relancer la clôture.',
    tag: 'Humain',
    preview: <>
      <div className="demo-row"><span className="demo-chip demo-chip-ok">Prêt</span><strong>Reprise à approuver</strong></div>
      <div className="demo-approval">
        <span className="demo-avatar" aria-hidden="true">RC</span>
        <div><strong>Responsable de clôture</strong><p className="demo-meta">Décision enregistrée dans le dossier</p></div>
      </div>
      <span className="demo-button">Approuver la reprise <span aria-hidden="true">→</span></span>
    </>,
  },
  {
    title: 'Contrôler les totaux',
    detail: 'La clôture reprend et compare les débits et les crédits avant de publier.',
    tag: 'Contrôle',
    preview: <>
      <div className="demo-row"><span className="demo-chip demo-chip-ok">R7</span><strong>Totaux équilibrés</strong></div>
      <dl className="demo-totals">
        <div><dt>Débits</dt><dd>12 480,00 €</dd></div>
        <div><dt>Crédits</dt><dd>12 480,00 €</dd></div>
        <div><dt>Écart</dt><dd className="demo-zero">0,00 €</dd></div>
      </dl>
      <p className="demo-meta">3 rapports Gold publiés</p>
    </>,
  },
]

function RecoverySection() {
  const [active, setActive] = useState(0)
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    if (paused || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const timer = setInterval(() => setActive(step => (step + 1) % recoverySteps.length), 4200)
    return () => clearInterval(timer)
  }, [paused])

  const step = recoverySteps[active]
  return <section className="lx-recovery landing-panel" id="reprise" aria-labelledby="landing-recovery-title"
    onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
    <div className="lx-recovery-intro">
      <p className="landing-kicker lx-kicker">Reprise</p>
      <h2 id="landing-recovery-title">De l’incident <span>à la reprise.</span></h2>
      <p className="lx-lead">Quatre étapes, toujours dans le même ordre. Rien n’est relancé sans test ni décision humaine.</p>
      <div className="lx-steps" role="tablist" aria-label="Étapes de la reprise" aria-orientation="vertical"
        style={{ '--lx-progress': `${(active + 1) / recoverySteps.length}` } as CSSProperties}>
        {recoverySteps.map((item, index) => <button key={item.title} type="button" role="tab" id={`lx-step-${index}`}
          aria-selected={index === active} aria-controls="lx-step-panel" tabIndex={index === active ? 0 : -1}
          className="lx-step" data-done={index < active}
          onClick={() => { setActive(index); setPaused(true) }}
          onKeyDown={event => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            event.preventDefault()
            const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + recoverySteps.length) % recoverySteps.length
            setActive(next); setPaused(true)
            document.getElementById(`lx-step-${next}`)?.focus()
          }}>
          <span className="lx-step-dot" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
          <span className="lx-step-text"><strong>{item.title}</strong><small><span>{item.detail}</span></small></span>
        </button>)}
      </div>
    </div>
    <div className="lx-demo" id="lx-step-panel" role="tabpanel" aria-labelledby={`lx-step-${active}`}>
      <div className="lx-demo-bar">
        <span className="lx-demo-dots" aria-hidden="true"><i /><i /><i /></span>
        <span>Exemple de dossier</span>
        <span className="lx-demo-tag">{step.tag}</span>
      </div>
      <div className="lx-demo-body" key={active}>{step.preview}</div>
      <div className="lx-demo-foot">
        {recoverySteps.map((item, index) => <span key={item.title} data-state={index < active ? 'done' : index === active ? 'current' : 'waiting'} />)}
      </div>
      <a className="landing-action landing-action-secondary lx-demo-link" href="#reception">Voir les vrais incidents <span aria-hidden="true">↗</span></a>
    </div>
  </section>
}

const agents = [
  { title: 'Diagnostic', detail: 'Analyse les incidents qu’aucune règle ne couvre.', output: 'cause · confiance 86 %' },
  { title: 'Superviseur', detail: 'Décide entre une reprise et une revue humaine.', output: 'reprise | revue humaine' },
  { title: 'Reprise', detail: 'Prépare un plan, toujours testé sur une copie.', output: 'plan → bac à sable' },
  { title: 'Passation', detail: 'Résume les faits vérifiés pour l’équipe.', output: 'résumé · prochaine action' },
]

function AgentsSection() {
  return <section className="lx-agents" id="agents" aria-labelledby="landing-agents-title">
    <header className="landing-section-heading">
      <div>
        <p className="landing-kicker lx-kicker">Agents IA</p>
        <h2 id="landing-agents-title">Des agents <span>encadrés.</span></h2>
      </div>
      <a className="landing-action landing-action-secondary" href="#incidents">Ouvrir un dossier <span aria-hidden="true">↗</span></a>
    </header>
    <ol className="ag-track">
      {agents.map((agent, index) => <li className="ag-step" key={agent.title} style={{ '--i': index } as CSSProperties}>
        <span className="ag-node" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
        <h3>{agent.title}</h3>
        <p>{agent.detail}</p>
        <code className="ag-output">{agent.output}</code>
      </li>)}
    </ol>
    <p className="ag-note"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>Aucun agent n’agit seul : chaque plan passe par le bac à sable puis par une approbation humaine.</p>
  </section>
}

function WorkspaceSection() {
  return <nav className="lx-workspace" aria-labelledby="workspace-links-title">
    <header className="landing-section-heading">
      <div>
        <p className="landing-kicker lx-kicker">Espaces de travail</p>
        <h2 id="workspace-links-title">Reprenez là où <span>vous en étiez.</span></h2>
      </div>
    </header>
    <div className="lx-tiles">
      <a className="landing-panel lx-tile lx-tile-wide" href="#atelier-cloture">
        <div className="lx-tile-preview lx-preview-upload" aria-hidden="true">
          <span className="lx-upload-arrow">↑</span>
          <span className="lx-file"><i />transactions.csv</span>
        </div>
        <div className="lx-tile-copy"><strong>Atelier de clôture</strong><p>Importer un CSV ou lancer un scénario de démonstration.</p></div>
        <span className="lx-tile-arrow" aria-hidden="true">↗</span>
      </a>
      <a className="landing-panel lx-tile" href="#reception">
        <div className="lx-tile-preview lx-preview-inbox" aria-hidden="true">
          <span data-tone="alert"><i />À traiter</span>
          <span data-tone="warn"><i />En cours</span>
          <span data-tone="ok"><i />Résolu</span>
        </div>
        <div className="lx-tile-copy"><strong>Boîte de réception</strong><p>Les incidents et leur prochaine action.</p></div>
        <span className="lx-tile-arrow" aria-hidden="true">↗</span>
      </a>
      <a className="landing-panel lx-tile" href="#airflow">
        <div className="lx-tile-preview lx-preview-runs" aria-hidden="true">
          {[62, 80, 45, 90, 30, 72, 85, 55, 95, 68].map((height, index) =>
            <i key={index} style={{ height: `${height}%` }} data-failed={index === 4 || index === 7} />)}
        </div>
        <div className="lx-tile-copy"><strong>Exécutions Airflow</strong><p>Résultats des tâches et reprises validées.</p></div>
        <span className="lx-tile-arrow" aria-hidden="true">↗</span>
      </a>
    </div>
  </nav>
}

function ClosingCta() {
  return <section className="lx-cta" aria-labelledby="lx-cta-title">
    <div>
      <h2 id="lx-cta-title">Prêt pour la <span>prochaine clôture&nbsp;?</span></h2>
      <p>Lancez un scénario, suivez les alertes et validez chaque reprise depuis {brandName}.</p>
    </div>
    <div className="landing-actions">
      <a className="landing-action" href="#atelier-cloture">Lancer une clôture <span aria-hidden="true">→</span></a>
      <a className="landing-action landing-action-secondary" href="#supervision">Tableau de bord <span aria-hidden="true">↗</span></a>
    </div>
  </section>
}

const statusLabels = { loading: 'Vérification de l’API…', online: 'API ReFlow opérationnelle', offline: 'API ReFlow injoignable' }

export function LandingFooter({ status }: { status: 'loading' | 'online' | 'offline' }) {
  return <footer className="lx-footer">
    <div className="lx-footer-grid">
      <div className="lx-footer-brand">
        <a className="landing-brand" href="#accueil" aria-label={`${brandName}, retour en haut`}><Brand size={30} /></a>
        <p>Prévision, diagnostic et reprise contrôlée de la clôture bancaire.</p>
        <span className="lx-status" data-status={status}><i aria-hidden="true" />{statusLabels[status]}</span>
      </div>
      <nav aria-label="Produit"><h3>Produit</h3>
        <a href="#supervision">Vue d’ensemble</a><a href="#atelier-cloture">Atelier de clôture</a>
        <a href="#reception">Boîte de réception</a><a href="#incidents">Dossiers d’incident</a>
      </nav>
      <nav aria-label="Technique"><h3>Technique</h3>
        <a href="#airflow">Exécutions Airflow</a><a href="#pipeline-cloture">Pipeline de clôture</a>
      </nav>
      <nav aria-label="Découvrir"><h3>Découvrir</h3>
        <a href="#pipeline">Pipeline</a><a href="#alertes">Alertes</a><a href="#reprise">Reprise</a><a href="#agents">Agents IA</a>
      </nav>
    </div>
    <p className="lx-footer-bottom">
      <span>© {new Date().getFullYear()} {brandName} · DataRescue</span>
      <span>Bronze · Silver · Gold · Airflow</span>
      <a href="#accueil">Haut de page <span aria-hidden="true">↑</span></a>
    </p>
    <p className="lx-footer-watermark" aria-hidden="true">{brandName}</p>
  </footer>
}

export default function LandingSections() {
  return <>
    <RecoverySection />
    <AgentsSection />
    <WorkspaceSection />
    <ClosingCta />
  </>
}
