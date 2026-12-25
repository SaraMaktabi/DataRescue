import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { apiJson, roleHints, roleLabels, useUser, type Role } from './auth'
import Brand from './Brand'
import { NavIcon } from './icons'
import './admin.css'

type Account = {
  username: string; name: string; role: Role; active: boolean; created_at: string; connected: boolean; launches: number
}
type Activity = { at: string; author: string; action: string; kind: 'account' | 'launch' }
type AccountEvent = { id: number; author: string; action: string; created_at: string }
type Directory = { users: Account[]; activity: Activity[]; events: AccountEvent[] }
type Service = { name: string; ok: boolean; detail: string }
/** Enregistre un changement et renvoie le message d'erreur, ou null si tout va bien. */
type Save = (path: string, body: object, message: string) => Promise<string | null>

const roles = Object.keys(roleLabels) as Role[]
const roleTones: Record<Role, string> = { operator: 'role-operator', manager: 'role-manager', admin: 'role-admin' }
const minPassword = 10
const periods = [7, 14] as const
const percent = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 0 })
const fullDay = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })
const shortDay = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' })
const moment = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
const day = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium' })

/** 16 caractères parmi 32, sans ceux qui se confondent (0/o, 1/l). */
function generatePassword() {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789'
  const characters = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => alphabet[byte & 31])
  return characters.join('').replace(/(.{4})(?=.)/g, '$1-')
}

function suggestUsername(name: string) {
  return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '').slice(0, 40)
}

function RoleChoice({ value, name, disabled, onChange }: {
  value: Role; name: string; disabled: boolean; onChange: (role: Role) => void
}) {
  return <fieldset className="role-choice" disabled={disabled}>
    <legend>Rôle</legend>
    {roles.map(role => <label key={role} className={roleTones[role]}>
      <input type="radio" name={name} checked={value === role} onChange={() => onChange(role)} />
      <strong>{roleLabels[role]}</strong><small>{roleHints[role]}</small>
    </label>)}
  </fieldset>
}

function PasswordField({ label, value, disabled, optional = false, onChange }: {
  label: string; value: string; disabled: boolean; optional?: boolean; onChange: (value: string) => void
}) {
  const [visible, setVisible] = useState(false)
  return <div className="admin-password">
    <label>{label}
      <input type={visible ? 'text' : 'password'} value={value} autoComplete="new-password" minLength={minPassword} maxLength={200}
        required={!optional} placeholder={optional ? 'Laisse vide pour ne rien changer' : `${minPassword} caractères minimum`} disabled={disabled} onChange={event => onChange(event.target.value)} />
    </label>
    <div>
      <button type="button" className="text-link" disabled={disabled} onClick={() => {
        onChange(generatePassword())
        setVisible(true)
      }}>Générer</button>
      <button type="button" className="text-link" aria-pressed={visible} aria-label="Afficher le mot de passe"
        onClick={() => setVisible(current => !current)}>{visible ? 'Masquer' : 'Afficher'}</button>
    </div>
  </div>
}

/** Dernier affichage d'un mot de passe, pour le transmettre. */
function Credentials({ titleId, title, name, username, password, onClose }: {
  titleId: string; title: string; name: string; username: string; password: string; onClose: () => void
}) {
  const [copyStatus, setCopyStatus] = useState('')
  return <div className="admin-form">
    <h2 id={titleId}>{title}</h2>
    <p>Transmets ces identifiants à {name}. Le mot de passe ne sera plus affiché.</p>
    <dl><dt>Identifiant</dt><dd>{username}</dd><dt>Mot de passe</dt><dd>{password}</dd></dl>
    {copyStatus && <p role="status">{copyStatus}</p>}
    <footer>
      <button type="button" className="button button-secondary" onClick={() => {
        navigator.clipboard.writeText(`Identifiant : ${username}\nMot de passe : ${password}`)
          .then(() => setCopyStatus('Identifiants copiés.'), () => setCopyStatus('Copie impossible. Sélectionne le texte ci-dessus.'))
      }}>Copier</button>
      <button type="button" className="button button-primary" autoFocus onClick={onClose}>Terminer</button>
    </footer>
  </div>
}

function NewAccount({ onSave, onClose }: { onSave: Save; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState('')
  const [customUsername, setCustomUsername] = useState<string | null>(null)
  const [role, setRole] = useState<Role>('operator')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState(false)
  const username = customUsername ?? suggestUsername(name)

  useEffect(() => { dialog.current?.showModal() }, [])

  async function create(event: FormEvent) {
    event.preventDefault()
    setPending(true)
    const failure = await onSave('/api/admin/users', { username, name, role, password }, `Compte de ${name.trim()} créé.`)
    setPending(false)
    setError(failure)
    setCreated(!failure)
  }

  return <dialog ref={dialog} className="admin-dialog" aria-labelledby="new-account-title" onClose={onClose}>
    {created ? <Credentials titleId="new-account-title" title="Compte créé" name={name.trim()} username={username.toLowerCase()}
      password={password} onClose={() => dialog.current?.close()} /> : <form className="admin-form" onSubmit={create}>
      <h2 id="new-account-title">Nouveau compte</h2>
      <div className="admin-form-pair">
        <label>Nom affiché<input value={name} maxLength={80} required autoFocus disabled={pending} autoComplete="off"
          onChange={event => setName(event.target.value)} /></label>
        <label>Identifiant<input value={username} minLength={3} maxLength={40} pattern="[a-zA-Z0-9._\-]+" required disabled={pending}
          title="Lettres sans accent, chiffres, point ou tiret" autoCapitalize="none" autoComplete="off" spellCheck={false}
          onChange={event => setCustomUsername(event.target.value)} /></label>
      </div>
      <RoleChoice name="new-role" value={role} disabled={pending} onChange={setRole} />
      <PasswordField label="Mot de passe" value={password} disabled={pending} onChange={setPassword} />
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <footer>
        <button type="button" className="button button-secondary" disabled={pending} onClick={() => dialog.current?.close()}>Annuler</button>
        <button className="button button-primary" disabled={pending}>{pending ? 'Création…' : 'Créer le compte'}</button>
      </footer>
    </form>}
  </dialog>
}

function EditAccount({ account, me, onSave, onClose }: { account: Account; me: boolean; onSave: Save; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [role, setRole] = useState(account.role)
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [replaced, setReplaced] = useState(false)

  useEffect(() => { dialog.current?.showModal() }, [])

  async function change(body: { role?: Role; password?: string; active?: boolean }, message: string) {
    setPending(true)
    const failure = await onSave(`/api/admin/users/${encodeURIComponent(account.username)}`, body, message)
    setPending(false)
    setError(failure)
    if (failure) return
    // Le mot de passe d'une autre personne doit pouvoir lui être transmis.
    if (body.password && !me) setReplaced(true)
    else dialog.current?.close()
  }

  return <dialog ref={dialog} className="admin-dialog" aria-labelledby="edit-account-title" onClose={onClose}>
    {replaced ? <Credentials titleId="edit-account-title" title="Compte modifié" name={account.name} username={account.username}
      password={password} onClose={() => dialog.current?.close()} /> : <form className="admin-form" onSubmit={event => {
      event.preventDefault()
      void change({ ...(role !== account.role && { role }), ...(password && { password }) }, `Compte de ${account.name} modifié.`)
    }}>
      <header className="account-person">
        <span className={`account-avatar ${roleTones[account.role]}`} aria-hidden="true">{account.name.slice(0, 1).toUpperCase()}</span>
        <div className="account-identity"><h2 id="edit-account-title">Modifier {account.name}</h2>
          <small>{account.username} · {account.active ? 'actif' : 'désactivé'}</small></div>
      </header>
      {!me && <RoleChoice name="edit-role" value={role} disabled={pending} onChange={setRole} />}
      <PasswordField label="Nouveau mot de passe" value={password} optional disabled={pending} onChange={setPassword} />
      <p>{me ? 'Tu devras te reconnecter après ce changement. Un autre admin peut modifier ton rôle.'
        : `${account.name} devra se reconnecter après chaque changement.`}</p>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <footer>
        {!me && <button type="button" className={`button button-secondary account-access${account.active ? ' account-disable' : ''}`} disabled={pending}
          title={account.active ? 'Bloque la connexion. L’historique est conservé.' : undefined}
          onClick={() => void change({ active: !account.active }, `Compte de ${account.name} ${account.active ? 'désactivé' : 'réactivé'}.`)}>
          {account.active ? 'Désactiver' : 'Réactiver'}</button>}
        <button type="button" className="button button-secondary" disabled={pending} onClick={() => dialog.current?.close()}>Annuler</button>
        <button className="button button-primary" disabled={pending || (role === account.role && !password)}>
          {pending ? 'Enregistrement…' : 'Enregistrer'}</button>
      </footer>
    </form>}
  </dialog>
}

function Metric({ label, value, hint, icon, tone = 'neutral', meter }: {
  label: string; value: string | number; hint: string; icon: string; tone?: string; meter?: number
}) {
  return <div className={`metric panel admin-metric ${tone}`}>
    <span>{label}</span><strong>{value}</strong><small>{hint}</small>
    {meter !== undefined && <span className="metric-meter"><i style={{ width: `${meter * 100}%` }} /></span>}
    <span className="admin-metric-icon" aria-hidden="true"><NavIcon page={icon} /></span>
  </div>
}

function plural(count: number, word: string) {
  return `${count} ${word}${count > 1 ? 's' : ''}`
}

/** Carte sombre, comme celle de la vue d'ensemble : qui est connecté en ce moment. */
function TeamCard({ accounts }: { accounts: Account[] }) {
  const connected = accounts.filter(account => account.connected)
  const active = accounts.filter(account => account.active).length
  return <section className="bank-card team-card" aria-labelledby="team-title">
    <div className="bank-card-top"><h2 id="team-title">Équipe connectée</h2><span className="bank-wordmark"><Brand size={20} /></span></div>
    <div className="bank-score"><strong>{connected.length}<small> / {active}</small></strong>
      <span>sessions ouvertes sur les comptes actifs</span></div>
    <ul>{connected.slice(0, 3).map(account => <li key={account.username}>
      <span aria-hidden="true">{account.name.slice(0, 1).toUpperCase()}</span>
      <div><strong>{account.name}</strong><small>{roleLabels[account.role]}</small></div>
    </li>)}
      {connected.length > 3 && <li className="team-more">et {plural(connected.length - 3, 'autre')}</li>}</ul>
  </section>
}

function ActivityChart({ activity }: { activity: Activity[] }) {
  const [period, setPeriod] = useState<(typeof periods)[number]>(14)
  const [hovered, setHovered] = useState<number | null>(null)
  const days = Array.from({ length: period }, (_, index) => {
    const date = new Date()
    date.setDate(date.getDate() - (period - 1 - index))
    const events = activity.filter(event => new Date(event.at).toDateString() === date.toDateString())
    return { date, total: events.length, launches: events.filter(event => event.kind === 'launch').length }
  })
  const step = Math.max(1, Math.ceil(Math.max(...days.map(item => item.total)) / 4))
  const focus = hovered ?? period - 1
  const shown = days[focus]
  return <section className="panel overview-panel overview-activity" aria-labelledby="activity-title">
    <header className="section-heading overview-chart-header">
      <div><h2 id="activity-title">Actions par jour</h2><p>Changements de comptes et lancements</p></div>
      <div className="segmented-control overview-period" role="group" aria-label="Période">
        {periods.map(length => <button key={length} type="button" aria-pressed={period === length}
          onClick={() => { setPeriod(length); setHovered(null) }}>{length} jours</button>)}
      </div>
    </header>
    <div className="activity-chart" onMouseLeave={() => setHovered(null)}>
      <div className="activity-axis" aria-hidden="true">{[4, 3, 2, 1, 0].map(tick => <span key={tick}>{step * tick}</span>)}</div>
      <ol className="activity-bars" style={{ '--days': period } as CSSProperties} data-focus={hovered !== null}>
        {days.map((item, index) => {
          const height = `${item.total / (step * 4) * 100}%`
          return <li key={item.date.toDateString()} data-active={focus === index}>
            <button type="button" aria-label={`${fullDay.format(item.date)} : ${plural(item.total, 'action')}, dont ${plural(item.launches, 'lancement')}`}
              onMouseEnter={() => setHovered(index)} onFocus={() => setHovered(index)} onBlur={() => setHovered(null)}>
              {item.total > 0 ? <span className="activity-stack" aria-hidden="true" style={{ height }}><span style={{ flexGrow: 1 }} /></span>
                : <span className="activity-zero" aria-hidden="true" />}
              {focus === index && item.total > 0 && <span className="activity-total" aria-hidden="true" style={{ bottom: height }}>{item.total}</span>}
            </button>
            <span className="activity-day" aria-hidden="true">{(period - 1 - index) % (period === 7 ? 2 : 4) === 0 ? shortDay.format(item.date) : ''}</span>
          </li>
        })}
      </ol>
    </div>
    <footer className="activity-foot"><p className="activity-readout" role="status">
      <strong>{fullDay.format(shown.date)}</strong>
      <span>{plural(shown.total - shown.launches, 'changement')} de compte</span><span>{plural(shown.launches, 'lancement')}</span>
    </p></footer>
  </section>
}

function RoleChart({ accounts }: { accounts: Account[] }) {
  const [focused, setFocused] = useState<Role | null>(null)
  let offset = 0
  const parts = roles.map(role => {
    const count = accounts.filter(account => account.role === role).length
    const share = count / accounts.length * 100
    const part = { role, count, share, offset }
    offset += share
    return part
  })
  const several = parts.filter(part => part.count > 0).length > 1
  const current = parts.find(part => part.role === focused)
  return <section className="panel overview-panel overview-distribution" aria-labelledby="roles-title">
    <header className="section-heading"><h2 id="roles-title">Comptes par rôle</h2></header>
    <div className="overview-distribution-body" onMouseLeave={() => setFocused(null)}>
      <svg className="incident-ring" viewBox="0 0 120 120" role="img" aria-label={parts.map(part => `${roleLabels[part.role]} ${part.count}`).join(', ')}>
        <circle className="incident-ring-track" cx="60" cy="60" r="48" />
        {parts.filter(part => part.count > 0).map(part => <circle key={part.role} className={`incident-ring-arc ${roleTones[part.role]}`}
          data-dim={focused && focused !== part.role ? '' : undefined} cx="60" cy="60" r="48" pathLength={100}
          strokeDasharray={several ? `${part.share - 1.5} ${101.5 - part.share}` : undefined} strokeDashoffset={-part.offset}
          onMouseEnter={() => setFocused(part.role)} />)}
        <text x="60" y="59" textAnchor="middle" className="incident-ring-value">{current?.count ?? accounts.length}</text>
        <text x="60" y="75" textAnchor="middle" className="incident-ring-label">{current ? roleLabels[current.role] : 'Comptes'}</text>
      </svg>
      <ul className="distribution-legend">{parts.map(part => <li key={part.role} className={roleTones[part.role]}
        data-dim={focused && focused !== part.role ? '' : undefined} onMouseEnter={() => setFocused(part.role)}>
        <span>{roleLabels[part.role]}</span><strong>{part.count}<small>{percent.format(part.share / 100)}</small></strong>
        <i aria-hidden="true"><b style={{ width: `${part.share}%` }} /></i>
      </li>)}</ul>
    </div>
  </section>
}

const columns = {
  name: 'Personne', role: 'Rôle', active: 'État', connected: 'Session', launches: 'Lancements', created_at: 'Créé le',
} as const
type Column = keyof typeof columns
// Premier clic : actifs, connectés et plus grands nombres d'abord.
const largestFirst: Column[] = ['active', 'connected', 'launches']

function compare(a: Account, b: Account, column: Column) {
  if (column === 'role') return roles.indexOf(a.role) - roles.indexOf(b.role)
  if (column === 'name' || column === 'created_at') return a[column].localeCompare(b[column], 'fr')
  return Number(a[column]) - Number(b[column])
}

const noFilter = { search: '', role: '', state: '', session: '' }

function AccountTable({ accounts, onSave }: { accounts: Account[]; onSave: Save }) {
  const user = useUser()
  const [filters, setFilters] = useState(noFilter)
  const [sort, setSort] = useState<{ column: Column; reverse: boolean }>({ column: 'name', reverse: false })
  const [editing, setEditing] = useState<string | null>(null)
  const query = filters.search.trim().toLowerCase()
  const shown = accounts.filter(account => `${account.name} ${account.username}`.toLowerCase().includes(query)
    && (!filters.role || account.role === filters.role)
    && (!filters.state || account.active === (filters.state === 'active'))
    && (!filters.session || account.connected === (filters.session === 'open')))
    .sort((a, b) => compare(a, b, sort.column) * (sort.reverse ? -1 : 1) || a.name.localeCompare(b.name, 'fr'))
  const filtered = Object.values(filters).some(Boolean)
  const edited = accounts.find(account => account.username === editing)

  const select = (key: 'role' | 'state' | 'session', label: string, options: [string, string][]) =>
    <label className="filter-label">{label}
      <span className="filter-input filter-select">
        <select value={filters[key]} onChange={event => setFilters({ ...filters, [key]: event.target.value })}>
          <option value="">Tous</option>
          {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        </select>
      </span>
    </label>

  return <>
    <div className="filter-bar admin-filters" role="group" aria-label="Filtres des comptes">
      <label className="filter-label">Rechercher
        <span className="filter-input filter-search">
          <input type="search" value={filters.search} placeholder="Nom ou identifiant…"
            onChange={event => setFilters({ ...filters, search: event.target.value })} />
        </span>
      </label>
      {select('role', 'Rôle', roles.map(role => [role, roleLabels[role]]))}
      {select('state', 'État', [['active', 'Actif'], ['disabled', 'Désactivé']])}
      {select('session', 'Session', [['open', 'Ouverte'], ['closed', 'Fermée']])}
      <button type="button" className="button button-secondary filter-reset" disabled={!filtered}
        onClick={() => setFilters(noFilter)}>Effacer</button>
    </div>
    <div className="admin-table-scroll">
      <table className="admin-table">
        <caption className="sr-only">Comptes ReFlow</caption>
        <thead><tr>
          {(Object.keys(columns) as Column[]).map(column => <th key={column} scope="col" data-column={column}
            aria-sort={sort.column === column ? sort.reverse ? 'descending' : 'ascending' : undefined}>
            <button type="button" onClick={() => setSort({ column, reverse: sort.column === column ? !sort.reverse : largestFirst.includes(column) })}>
              {columns[column]}<span aria-hidden="true">{sort.column === column ? sort.reverse ? '↓' : '↑' : '↕'}</span></button>
          </th>)}
          <th scope="col"><span className="sr-only">Actions</span></th>
        </tr></thead>
        <tbody>{shown.map(account => {
          const me = account.username === user.username
          return <tr key={account.username} data-active={account.active}>
              <th scope="row"><div className="account-person">
                <span className={`account-avatar ${roleTones[account.role]}`} aria-hidden="true">{account.name.slice(0, 1).toUpperCase()}</span>
                <div className="account-identity"><strong>{account.name}{me && <em>Toi</em>}</strong><small>{account.username}</small></div>
              </div></th>
              <td><span className={`account-role ${roleTones[account.role]}`}>{roleLabels[account.role]}</span></td>
              <td data-column="active"><span className="account-state" data-on={account.active}>{account.active ? 'Actif' : 'Désactivé'}</span></td>
              <td data-column="connected">{account.connected ? 'Ouverte' : 'Fermée'}</td>
              <td data-column="launches">{account.launches}</td>
              <td data-column="created_at">{day.format(new Date(account.created_at))}</td>
              <td><button type="button" className="button button-secondary" aria-haspopup="dialog"
                aria-label={`Modifier le compte de ${account.name}`} onClick={() => setEditing(account.username)}>Modifier</button></td>
            </tr>
        })}</tbody>
      </table>
    </div>
    <p className="admin-count" role="status">{shown.length === 0 ? 'Aucun compte ne correspond aux filtres.'
      : filtered ? `${shown.length} sur ${plural(accounts.length, 'compte')}` : plural(accounts.length, 'compte')}</p>
    {edited && <EditAccount account={edited} me={edited.username === user.username} onSave={onSave} onClose={() => setEditing(null)} />}
  </>
}

function actionLabel(action: string) {
  return action.replace(/\((operator|manager|admin)\)$/, (_, role: Role) => `(${roleLabels[role]})`)
}

function RecentActivity({ activity }: { activity: Activity[] }) {
  return <section className="panel overview-panel admin-block" aria-labelledby="recent-title">
    <header className="section-heading"><h2 id="recent-title">Activité récente</h2><a className="text-link" href="#journal">Journal d’audit</a></header>
    <div>
      {activity.length === 0 && <p className="admin-empty">Aucune action récente.</p>}
      <ul>{activity.slice(0, 4).map((event, index) => <li key={index}>
        <strong>{actionLabel(event.action)}</strong>
        <p>{event.author} · <time dateTime={event.at}>{moment.format(new Date(event.at))}</time></p>
      </li>)}</ul>
    </div>
  </section>
}

function Services({ services, error, onRefresh }: { services: Service[] | null; error: string; onRefresh: () => void }) {
  return <section className="panel overview-panel admin-block" aria-labelledby="services-title">
    <header className="section-heading"><h2 id="services-title">État des services</h2>
      <button type="button" className="text-link" disabled={!services && !error} onClick={onRefresh}>Vérifier à nouveau</button></header>
    <div>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {!services && !error && <p className="admin-empty" role="status">Vérification des services…</p>}
      <ul>{services?.map(service => <li key={service.name} data-ok={service.ok}>
        <strong>{service.name}<span>{service.ok ? '✓ Disponible' : '! À vérifier'}</span></strong><p>{service.detail}</p>
      </li>)}</ul>
    </div>
  </section>
}

export default function AdminPage() {
  const [directory, setDirectory] = useState<Directory | null>(null)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [creating, setCreating] = useState(false)
  const [services, setServices] = useState<Service[] | null>(null)
  const [servicesError, setServicesError] = useState('')

  const checkServices = useCallback(() => {
    setServices(null)
    setServicesError('')
    apiJson<{ services: Service[] }>('/api/admin/services')
      .then(data => setServices(data.services), () => setServicesError('État des services indisponible.'))
  }, [])

  useEffect(() => {
    apiJson<Directory>('/api/admin/users')
      .then(setDirectory, () => setError('Liste des comptes indisponible. Recharge la page.'))
    checkServices()
  }, [checkServices])

  const save: Save = async (path, body, message) => {
    setFeedback('')
    try {
      setDirectory(await apiJson<Directory>(path, body))
      setFeedback(message)
      return null
    } catch (failure) {
      return failure instanceof Error ? failure.message : 'Enregistrement impossible.'
    }
  }

  if (error) return <p className="notice notice-error" role="alert">{error}</p>
  if (!directory) return <p role="status">Chargement des comptes…</p>
  const { users, activity, events } = directory
  const active = users.filter(account => account.active).length
  const launches = activity.filter(event => event.kind === 'launch').length
  const failing = services?.filter(service => !service.ok) ?? []

  return <div className="overview admin-page">
    <div className="overview-metrics" role="group" aria-label="Indicateurs des comptes">
      <Metric label="Comptes actifs" value={active} icon="#admin" meter={active / users.length}
        hint={active === users.length ? 'Aucun compte désactivé' : `sur ${users.length}, ${plural(users.length - active, 'désactivé')}`} />
      <Metric label="Lancements" value={launches} icon="#atelier-cloture" hint="Clôtures et tests, 14 jours" />
      <Metric label="Changements de comptes" value={activity.length - launches} icon="#journal" hint="Créations, rôles, accès, 14 jours" />
      <Metric label="Services disponibles" icon="#airflow" tone={failing.length || servicesError ? 'rose' : 'mint'}
        value={services ? `${services.length - failing.length}/${services.length}` : '…'} meter={services ? 1 - failing.length / services.length : undefined}
        hint={servicesError || (!services ? 'Vérification…' : failing.map(service => `${service.name} à vérifier`).join(', ') || 'Tout fonctionne')} />
    </div>
    <div className="overview-primary"><TeamCard accounts={users} /><ActivityChart activity={activity} /></div>
    <section className="panel admin-accounts" aria-labelledby="accounts-title">
      <header><h2 id="accounts-title">Comptes</h2>
        <button type="button" className="button button-primary" onClick={() => setCreating(true)}>
          <span aria-hidden="true">+</span> Nouveau compte</button></header>
      <p className="admin-feedback" role="status">{feedback}</p>
      <AccountTable accounts={users} onSave={save} />
      {creating && <NewAccount onSave={save} onClose={() => setCreating(false)} />}
    </section>
    <div className="admin-columns"><RoleChart accounts={users} /><RecentActivity activity={activity} />
      <Services services={services} error={servicesError} onRefresh={checkServices} /></div>
    <section className="panel overview-panel" aria-labelledby="account-journal-title">
      <header className="section-heading"><h2 id="account-journal-title">Journal des comptes</h2></header>
      {events.length ? <ol className="admin-journal">{events.map(event => <li key={event.id}>
        <time dateTime={event.created_at}>{moment.format(new Date(event.created_at))}</time>
        <span>{actionLabel(event.action)}</span><small>par {event.author}</small></li>)}</ol>
        : <p className="admin-empty">Aucun changement enregistré.</p>}
    </section>
  </div>
}
