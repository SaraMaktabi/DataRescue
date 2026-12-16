import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import Landing from './Landing'
import AirflowExecutions from './AirflowExecutions'
import ClosingStudio from './ClosingStudio'
import IncidentDossiers from './IncidentDossiers'
import IncidentInbox from './IncidentInbox'
import { type Execution, date } from './airflow'
import { Overview, Pipeline } from './Supervision'
import './style.css'

const pages = {
  '#supervision': { title: 'Vue d’ensemble', subtitle: 'Suivez les prévisions, les incidents et les reprises de la clôture bancaire.' },
  '#atelier-cloture': { title: 'Atelier de clôture', subtitle: 'Lancez, contrôlez et suivez vos scénarios dans Prevyn.' },
  '#reception': { title: 'Boîte de réception', subtitle: 'Retrouvez les incidents de clôture et leur prochaine action.' },
  '#incidents': { title: 'Dossiers d’incident', subtitle: 'Consultez les preuves, les correctifs et les décisions enregistrées.' },
  '#airflow': { title: 'Exécutions Airflow', subtitle: 'Consultez les résultats des tâches et approuvez les reprises validées.' },
  '#pipeline-cloture': { title: 'Pipeline de clôture', subtitle: 'De l’ingestion des transactions aux rapports Gold.' },
}
type Page = keyof typeof pages

function Dashboard({ page, route }: { page: Page; route: string }) {
  const [rows, setRows] = useState<Execution[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [updated, setUpdated] = useState<Date | null>(null)

  const refresh = useCallback(() => {
    setLoading(true)
    setError('')
    setRevision(value => value + 1)
  }, [])

  useEffect(() => {
    const request = new AbortController()
    async function load() {
      try {
        const response = await fetch('/api/airflow/executions', { signal: request.signal })
        if (!response.ok) throw new Error('Airflow indisponible.')
        const data: { executions: Execution[] } = await response.json()
        if (!request.signal.aborted) {
          // The collector provides a log URL for Airflow results. Predictions can arrive before their results.
          setRows(data.executions.filter(row => row.prediction || row.result?.log_url || row.diagnosis?.id === 'UNKNOWN'))
          setUpdated(new Date())
        }
      } catch {
        if (!request.signal.aborted) setError('Impossible de charger les résultats Airflow.')
      } finally {
        if (!request.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => request.abort()
  }, [revision])

  return <div className="app">
    <a className="skip-link" href="#dashboard-main" onClick={event => {
      event.preventDefault()
      document.getElementById('dashboard-main')?.focus()
    }}>Aller au contenu</a>
    <aside className="dashboard-sidebar">
      <p className="sidebar-caption">Supervision</p>
      <nav aria-label="Supervision">
        {Object.entries(pages).map(([href, item]) =>
          <a key={href} href={href} aria-current={href === page ? 'page' : undefined}>
            {href === '#pipeline-cloture' ? 'Pipeline' : item.title}
          </a>
        )}
      </nav>
      <a className="sidebar-home" href="#accueil">Retour à l’accueil <span aria-hidden="true">↗</span></a>
    </aside>
    <main id="dashboard-main" tabIndex={-1}>
      <div className="dashboard-content">
        {page !== '#atelier-cloture' && <header className="page-header">
          <div><h1>{pages[page].title}</h1><p>{pages[page].subtitle}</p></div>
          <div className="refresh-control">
            <button className="button button-secondary" onClick={refresh} disabled={loading}>
              <span aria-hidden="true">↻</span> {loading ? 'Actualisation…' : 'Actualiser'}
            </button>
            {updated && <time dateTime={updated.toISOString()} title="Heure du Maroc">Mis à jour le {date.format(updated)}</time>}
          </div>
        </header>}
        {error && <p className="notice notice-error" role="alert">{error}</p>}
        {loading && !updated && page !== '#atelier-cloture' && <p className="notice" role="status">Chargement des résultats Airflow…</p>}
        {updated && page === '#supervision' && <Overview rows={rows} />}
        {updated && page === '#reception' && <IncidentInbox rows={rows} onRefresh={refresh} />}
        {updated && page === '#incidents' && <IncidentDossiers rows={rows}
          selected={new URLSearchParams(route.split('?')[1]).get('incident')} onRefresh={refresh} />}
        {page === '#atelier-cloture' && <ClosingStudio rows={rows}
          filters={new URLSearchParams(route.split('?')[1])} onRefresh={refresh} />}
        {updated && page === '#airflow' && <AirflowExecutions key={route} rows={rows}
          filters={new URLSearchParams(route.split('?')[1])} onRefresh={refresh} />}
        {page === '#pipeline-cloture' && <Pipeline rows={rows} />}
      </div>
    </main>
  </div>
}

function pageFor(route: string): Page | null {
  const path = route.split('?')[0]
  if (path === '#executions' || path.startsWith('#executions/')) return '#airflow'
  if (path === '#modeles') return '#supervision'
  return Object.hasOwn(pages, path) ? path as Page : null
}

function App() {
  const [route, setRoute] = useState(window.location.hash)
  useEffect(() => {
    const navigate = () => {
      setRoute(window.location.hash)
      if (window.location.hash !== '#pipeline') window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  useEffect(() => {
    if (route === '#pipeline') document.getElementById('pipeline')?.scrollIntoView()
  }, [route])
  const page = pageFor(route)
  return page ? <Dashboard page={page} route={route} /> : <Landing />
}

const root = document.getElementById('root')
if (!root) throw new Error('Élément racine React introuvable.')
createRoot(root).render(<App />)
