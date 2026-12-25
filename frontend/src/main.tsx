import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import Landing from './Landing'
import AirflowExecutions from './AirflowExecutions'
import AdminPage from './AdminPage'
import { Login, UserProvider, apiFetch, apiJson, onSessionExpired, roleLabels, useRights, useUser, type User } from './auth'
import AuditJournal from './AuditJournal'
import ClosingStudio from './ClosingStudio'
import IncidentDossiers from './IncidentDossiers'
import IncidentInbox from './IncidentInbox'
import Brand, { brandName } from './Brand'
import { ThemeToggle } from './theme'
import { NavIcon } from './icons'
import { inboxItems } from './incidentWorkflow'
import { type Execution, date, loadExecutions } from './airflow'
import { Overview, Pipeline } from './Supervision'
import './style.css'
import './workbench.css'
import './overview.css'
import './filters.css'
import './theme-dark.css'
import './dashboard-polish.css'
import './sidebar.css'
import './select.css'

const pages = {
  '#supervision': { title: 'Vue d’ensemble', subtitle: 'Suis les clôtures bancaires, les alertes et les reprises.' },
  '#atelier-cloture': { title: 'Atelier de clôture', subtitle: 'Lancez, contrôlez et suivez vos scénarios dans ReFlow.' },
  '#reception': { title: 'Boîte de réception', subtitle: 'Vérifie les incidents en attente et retrouve leur prochaine action.' },
  '#incidents': { title: 'Dossiers d’incident', subtitle: 'Retrouve le diagnostic, le correctif et les échanges d’équipe.' },
  '#journal': { title: 'Journal d’audit', subtitle: 'Chaque décision du système, avec sa source et sa trace.' },
  '#admin': { title: 'Gestion des comptes', subtitle: 'Ajoute des personnes, choisis leur rôle et contrôle leur accès.' },
  '#airflow': { title: 'Exécutions Airflow', subtitle: 'Consultez les résultats des tâches et approuvez les reprises validées.' },
  '#pipeline-cloture': { title: 'Pipeline de clôture', subtitle: 'De l’ingestion des transactions aux rapports Gold.' },
}
type Page = keyof typeof pages
const primaryPages = ['#supervision', '#atelier-cloture', '#reception', '#incidents', '#journal'] as const
const adminPages = ['#admin', '#journal'] as const
const technicalPages = ['#airflow', '#pipeline-cloture'] as const
const landingSections = new Set(['#pipeline', '#alertes', '#reprise', '#agents'])

/** Onglet clair unique : il glisse sous le lien de la page ouverte. */
function NavTab({ page }: { page: Page }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const tab = ref.current!
    const nav = tab.parentElement!
    function place() {
      const link = nav.querySelector('a[aria-current="page"]')
      const box = link?.closest('details:not([open])') ? undefined : link?.getBoundingClientRect()
      tab.hidden = !box // Lien absent ou menu technique replié.
      if (!box) return
      const origin = nav.getBoundingClientRect()
      tab.style.top = `${box.top - origin.top + nav.scrollTop}px`
      tab.style.left = `${box.left - origin.left + nav.scrollLeft}px`
      tab.style.width = `${box.width}px`
      tab.style.height = `${box.height}px`
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(nav)
    return () => observer.disconnect()
  }, [page])
  return <span ref={ref} className="nav-tab" aria-hidden="true" />
}

function Dashboard({ page, route, onLogout }: { page: Page; route: string; onLogout: () => void }) {
  const user = useUser()
  const { operate, administer } = useRights()
  const idle = page === '#admin' // Cette page ne lit pas les exécutions.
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
    if (idle) return
    const request = new AbortController()
    async function load() {
      try {
        const executions = await loadExecutions(request.signal)
        if (!request.signal.aborted) {
          setRows(executions)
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
  }, [revision, idle])

  const todo = updated ? inboxItems(rows, []).filter(item => item.filter === 'todo').length : 0

  useEffect(() => {
    // Sur mobile, le menu défile horizontalement : garde l'onglet actif visible.
    document.querySelector('.dashboard-sidebar a[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [page])

  return <div className="app">
    <a className="skip-link" href="#dashboard-main" onClick={event => {
      event.preventDefault()
      document.getElementById('dashboard-main')?.focus()
    }}>Aller au contenu</a>
    <aside className="dashboard-sidebar">
      <a className="sidebar-brand" href={administer ? '#admin' : '#supervision'} aria-label={brandName}><Brand size={26} /></a>
      <nav aria-label={`Navigation de ${brandName}`}>
        <NavTab page={page} />
        {(administer ? adminPages : primaryPages).map(href => <a key={href} href={href} aria-current={href === page ? 'page' : undefined}>
          <NavIcon page={href} /><span>{pages[href].title}</span>
          {href === '#reception' && todo > 0 && <b className="nav-badge" aria-label={`${todo} incidents à traiter`}>{todo}</b>}
        </a>)}
        {!administer && <details className="sidebar-tools" open={technicalPages.some(item => item === page)}>
          <summary>Outils techniques</summary>
          {technicalPages.map(href => <a key={href} href={href} aria-current={href === page ? 'page' : undefined}>
            <NavIcon page={href} /><span>{pages[href].title}</span>
          </a>)}
        </details>}
      </nav>
      <div className="sidebar-user">
        <span className="team-avatar" aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</span>
        <div><strong title={user.name}>{user.name}</strong><small>{roleLabels[user.role]}</small></div>
        <button type="button" onClick={onLogout} aria-label="Se déconnecter" title="Se déconnecter"><NavIcon page="quitter" /></button>
      </div>
      <div className="sidebar-footer">
        <a className="sidebar-home" href="#accueil"><NavIcon page="accueil" /><span>Accueil</span></a>
        <ThemeToggle className="sidebar-theme" />
      </div>
    </aside>
    <main id="dashboard-main" tabIndex={-1}>
      <div className="dashboard-content" key={page}>
        {page !== '#atelier-cloture' && <header className="page-header">
          <div><h1>{pages[page].title}</h1><p>{pages[page].subtitle}</p></div>
          {page !== '#admin' && <div className="refresh-control">
            <div className="header-actions">
              {page === '#supervision' && operate && <a className="button button-primary" href="#atelier-cloture">Nouvelle clôture <span aria-hidden="true">→</span></a>}
              <button className="button button-secondary" onClick={refresh} disabled={loading}>
                <span aria-hidden="true">↻</span> {loading ? 'Actualisation…' : 'Actualiser'}
              </button>
            </div>
            {updated && <time dateTime={updated.toISOString()} title="Heure du Maroc">Mis à jour le {date.format(updated)}</time>}
          </div>}
        </header>}
        {error && page !== '#admin' && <p className="notice notice-error" role="alert">{error}</p>}
        {loading && !updated && page !== '#atelier-cloture' && page !== '#admin' && <div className="page-skeleton" role="status" aria-label="Chargement des résultats Airflow">
          <span /><span /><span /><span /><span className="page-skeleton-wide" /><span className="page-skeleton-wide" />
        </div>}
        {page === '#admin' && (administer ? <AdminPage /> : <p className="notice">Cette page est réservée à l’admin.</p>)}
        {updated && page === '#supervision' && <Overview rows={rows} />}
        {updated && page === '#reception' && <IncidentInbox rows={rows} onRefresh={refresh} />}
        {updated && page === '#incidents' && <IncidentDossiers rows={rows}
          selected={new URLSearchParams(route.split('?')[1]).get('incident')} onRefresh={refresh} />}
        {page === '#atelier-cloture' && <ClosingStudio rows={rows}
          filters={new URLSearchParams(route.split('?')[1])} onRefresh={refresh} />}
        {updated && page === '#airflow' && <AirflowExecutions key={route} rows={rows}
          filters={new URLSearchParams(route.split('?')[1])} onRefresh={refresh} />}
        {updated && page === '#journal' && <AuditJournal rows={rows} />}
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
      if (!landingSections.has(window.location.hash)) window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  useEffect(() => {
    if (landingSections.has(route)) document.getElementById(route.slice(1))?.scrollIntoView()
  }, [route])
  const [user, setUser] = useState<User | null>()
  const [error, setError] = useState('')
  useEffect(() => {
    apiJson<{ user: User | null }>('/api/auth/me').then(data => setUser(data.user))
      .catch(() => setError('ReFlow ne répond pas. Vérifie que FastAPI est démarré, puis recharge la page.'))
    return onSessionExpired(() => setUser(null))
  }, [])

  async function logout() {
    const response = await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => null)
    // En cas de panne, la session reste ouverte : l'écran ne doit pas dire le contraire.
    if (response?.ok || response?.status === 401) setUser(null)
    else window.alert('Déconnexion impossible. Réessaie dans un instant.')
  }

  const signIn = route.split('?')[0] === '#connexion'
  useEffect(() => {
    if (signIn && user) window.location.replace('#supervision')
  }, [signIn, user])

  const page = pageFor(route)
  if (!page && !signIn) return <Landing />
  if (error) return <p className="notice notice-error" role="alert">{error}</p>
  if (user === undefined) return null
  if (!user) return <Login onLogin={setUser} />
  if (!page) return null
  return <UserProvider value={user}><Dashboard page={user.role === 'admin' && page !== '#journal' ? '#admin' : page} route={route} onLogout={() => void logout()} /></UserProvider>
}

const root = document.getElementById('root')
if (!root) throw new Error('Élément racine React introuvable.')
createRoot(root).render(<App />)
