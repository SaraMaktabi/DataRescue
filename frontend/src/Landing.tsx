import '@fontsource-variable/manrope/wght.css'
import prevynSymbol from './assets/prevyn-symbol.png'
import prevynWordmark from './assets/prevyn-wordmark.png'
import PipelineFlow from './PipelineFlow'
import AlertTransition from './AlertTransition'
import './landing.css'

const workspaceLinks = [
  { href: '#atelier-cloture', title: 'Atelier de clôture', detail: 'Importer un CSV ou essayer une démonstration.', mark: '↑' },
  { href: '#reception', title: 'Boîte de réception', detail: 'Retrouver les incidents et la prochaine action.', mark: '↳' },
  { href: '#airflow', title: 'Exécutions Airflow', detail: 'Consulter les résultats et les reprises validées.', mark: '≋' },
]

const recoverySteps = [
  { title: 'Comprendre l’incident', detail: 'Ouvrir le dossier et consulter la cause signalée et les preuves collectées.' },
  { title: 'Tester le correctif', detail: 'Vérifier le résultat des contrôles sur une copie des données.' },
  { title: 'Approuver la reprise', detail: 'Une personne valide la relance après avoir examiné le test.' },
  { title: 'Contrôler les totaux', detail: 'Suivre la clôture et examiner tout écart entre les débits et les crédits.' },
]

export default function Landing() {
  return <div className="landing">
    <header className="landing-header">
      <a className="landing-brand" href="#accueil" aria-label="Prevyn, accueil">
        <img className="landing-brand-symbol" src={prevynSymbol} alt="" width="386" height="300" />
        <img className="landing-brand-wordmark" src={prevynWordmark} alt="" width="295" height="153" />
      </a>
      <nav className="landing-links" aria-label="Navigation principale">
        <a className="landing-nav" href="#pipeline">Pipeline</a>
        <a className="landing-nav" href="#alertes">Analyse des alertes</a>
        <a className="landing-nav" href="#reprise">Reprise</a>
        <a className="landing-nav" href="#agents">Agents IA</a>
      </nav>
      <a className="landing-action" href="#supervision">Supervision <span aria-hidden="true">↗</span></a>
    </header>
    <main className="landing-main">
      <section className="landing-hero" aria-labelledby="landing-title">
        <PipelineFlow />
        <div className="landing-copy">
          <p className="landing-kicker landing-kicker-hero">Supervision des pipelines de données</p>
          <h1 id="landing-title">Suivez vos pipelines.<br /><span>Anticipez les pannes.</span></h1>
          <p className="landing-summary">Suivez les alertes de la clôture bancaire, consultez les résultats Airflow et approuvez les reprises validées.</p>
          <div className="landing-actions">
            <a className="landing-action" href="#supervision">Accéder au tableau de bord <span aria-hidden="true">→</span></a>
            <a className="landing-action landing-action-secondary" href="#pipeline">Explorer le pipeline <span aria-hidden="true">↓</span></a>
          </div>
        </div>
      </section>
      <section className="pipeline-feature" id="pipeline" aria-labelledby="pipeline-feature-title">
        <div className="pipeline-window-copy">
          <h2 id="pipeline-feature-title">De la donnée brute<br /><span>à l’alerte.</span></h2>
          <p>La clôture bancaire ingère les données, les transforme et contrôle les résultats. Le prédicteur estime le risque avant le nettoyage Silver.</p>
          <a className="landing-action landing-action-secondary" href="#pipeline-cloture">Voir les étapes <span aria-hidden="true">↗</span></a>
        </div>
        <div className="landing-panel pipeline-window">
          <div className="pipeline-window-top"><span>Pipeline de clôture</span><span>Airflow</span></div>
          <ol className="pipeline-stages" aria-label="Étapes du pipeline">
            <li><strong>Bronze</strong><span>Ingestion</span></li>
            <li><strong>Silver</strong><span>Nettoyage et qualité</span></li>
            <li><strong>Gold</strong><span>Rapports et clôture</span></li>
          </ol>
        </div>
      </section>
      <AlertTransition />
      <section className="landing-recovery landing-panel" id="reprise" aria-labelledby="landing-recovery-title">
        <header className="landing-section-heading">
          <h2 id="landing-recovery-title">De l’incident <span>à la reprise.</span></h2>
          <a className="landing-action landing-action-secondary" href="#reception">Voir les incidents <span aria-hidden="true">↗</span></a>
        </header>
        <ol className="landing-recovery-steps">
          {recoverySteps.map(step => <li key={step.title}><h3>{step.title}</h3><p>{step.detail}</p></li>)}
        </ol>
      </section>
      <section className="landing-agents" id="agents" aria-labelledby="landing-agents-title">
        <header className="landing-section-heading">
          <h2 id="landing-agents-title">Les agents de <span>Prevyn.</span></h2>
          <a className="landing-action landing-action-secondary" href="#incidents">Ouvrir un dossier <span aria-hidden="true">↗</span></a>
        </header>
        <div className="landing-agent-list">
          <article className="landing-panel landing-agent">
            <span className="landing-panel-icon" aria-hidden="true">◎</span>
            <h3>Agent de diagnostic</h3>
            <p>Il examine les indices collectés et aide à proposer une vérification, par exemple tester le renommage d’une colonne sur une copie.</p>
          </article>
          <article className="landing-panel landing-agent">
            <span className="landing-panel-icon" aria-hidden="true">↳</span>
            <h3>Agent de passation</h3>
            <p>Il sélectionne les faits vérifiés du dossier et prépare un résumé à copier avec la prochaine action à transmettre.</p>
          </article>
        </div>
      </section>
      <nav className="landing-workspace" aria-labelledby="workspace-links-title">
        <h2 id="workspace-links-title">Ouvrir un espace de travail</h2>
        <div className="landing-workspace-links">{workspaceLinks.map(link => <a className="landing-panel workspace-tile" key={link.href} href={link.href}>
          <span className="landing-panel-icon" aria-hidden="true">{link.mark}</span>
          <strong>{link.title}</strong><p>{link.detail}</p>
          <span className="workspace-tile-arrow" aria-hidden="true">↗</span>
        </a>)}</div>
      </nav>
    </main>
    <footer className="landing-footer">
      <a className="landing-brand" href="#accueil" aria-label="Prevyn, retour en haut">
        <img className="landing-brand-symbol" src={prevynSymbol} alt="" width="386" height="300" />
        <img className="landing-brand-wordmark" src={prevynWordmark} alt="" width="295" height="153" />
      </a>
      <span>DataRescue · Supervision de la clôture bancaire</span>
      <a className="landing-nav" href="#supervision">Tableau de bord <span aria-hidden="true">↗</span></a>
    </footer>
  </div>
}
