import { useEffect, useState, type FormEvent } from 'react'
import { date } from './airflow'
import { apiJson, roleHints, roleLabels, useUser, type Role } from './auth'

type Account = { username: string; name: string; role: Role; active: boolean; created_at: string }
type AccountEvent = { id: number; author: string; action: string; created_at: string }
type AccountsData = { users: Account[]; events: AccountEvent[] }
type Service = { name: string; ok: boolean; detail: string }
const roles = Object.keys(roleLabels) as Role[]
const minPassword = 10

function Services() {
  const [services, setServices] = useState<Service[] | null>(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    let active = true
    apiJson<{ services: Service[] }>('/api/admin/services')
      .then(data => { if (active) setServices(data.services) })
      .catch(() => { if (active) setError('État des services indisponible.') })
    return () => { active = false }
  }, [revision])

  return <section className="panel admin-section" aria-labelledby="services-title">
    <header><h2 id="services-title">État des services</h2>
      <button type="button" className="button button-secondary" disabled={!services && !error} onClick={() => {
        setServices(null)
        setError('')
        setRevision(value => value + 1)
      }}>Vérifier à nouveau</button></header>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {!services && !error && <p role="status">Vérification des services…</p>}
    {services && <ul className="admin-services">{services.map(service => <li key={service.name} data-ok={service.ok}>
      <strong>{service.name}</strong><span>{service.ok ? 'Disponible' : 'À vérifier'}</span><p>{service.detail}</p>
    </li>)}</ul>}
  </section>
}

function AccountRow({ account, pending, onChange }: {
  account: Account; pending: boolean; onChange: (change: object, message: string) => Promise<boolean>
}) {
  const me = useUser().username === account.username
  const [password, setPassword] = useState('')
  return <li data-active={account.active}>
    <div className="admin-identity"><strong>{account.name}</strong>
      <small>{account.username}{me && ' · ton compte'}{!account.active && ' · désactivé'}</small></div>
    <label><span className="sr-only">Rôle de {account.name}</span>
      <select value={account.role} disabled={pending || me}
        onChange={event => void onChange({ role: event.target.value }, `Rôle de ${account.name} modifié.`)}>
        {roles.map(role => <option key={role} value={role}>{roleLabels[role]}</option>)}
      </select></label>
    <button type="button" className="button button-secondary" disabled={pending || me}
      onClick={() => void onChange({ active: !account.active }, `Compte de ${account.name} ${account.active ? 'désactivé' : 'réactivé'}.`)}>
      {account.active ? 'Désactiver' : 'Réactiver'}</button>
    <details><summary>Nouveau mot de passe</summary>
      <form onSubmit={event => {
        event.preventDefault()
        void onChange({ password }, `Mot de passe de ${account.name} remplacé.`).then(done => { if (done) setPassword('') })
      }}>
        <label><span className="sr-only">Nouveau mot de passe de {account.name}</span>
          <input type="password" value={password} autoComplete="new-password" minLength={minPassword} maxLength={200} required
            placeholder={`${minPassword} caractères minimum`} disabled={pending} onChange={event => setPassword(event.target.value)} /></label>
        <button className="button button-secondary" disabled={pending}>Remplacer</button>
      </form>
    </details>
  </li>
}

function Accounts() {
  const [data, setData] = useState<AccountsData | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [draft, setDraft] = useState({ username: '', name: '', role: 'operator' as Role, password: '' })

  useEffect(() => {
    let active = true
    apiJson<AccountsData>('/api/admin/users')
      .then(loaded => { if (active) setData(loaded) })
      .catch(() => { if (active) setError('Liste des comptes indisponible.') })
    return () => { active = false }
  }, [])

  async function save(path: string, body: object, message: string) {
    setPending(true)
    setError('')
    setFeedback('')
    try {
      setData(await apiJson<AccountsData>(path, body))
      setFeedback(message)
      return true
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Enregistrement impossible.')
      return false
    } finally {
      setPending(false)
    }
  }

  async function create(event: FormEvent) {
    event.preventDefault()
    if (await save('/api/admin/users', draft, `Compte de ${draft.name.trim()} créé.`)) {
      setDraft({ username: '', name: '', role: 'operator', password: '' })
    }
  }

  return <><section className="panel admin-section" aria-labelledby="accounts-title">
    <header><h2 id="accounts-title">Comptes</h2></header>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {feedback && <p className="team-feedback" role="status">{feedback}</p>}
    {data && <ul className="admin-accounts">{data.users.map(account => <AccountRow key={account.username} account={account}
      pending={pending} onChange={(change, message) => save(`/api/admin/users/${encodeURIComponent(account.username)}`, change, message)} />)}</ul>}
    <form className="admin-create" onSubmit={create}>
      <h3>Ajouter une personne</h3>
      <label>Nom affiché<input value={draft.name} maxLength={80} required disabled={pending}
        onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
      <label>Identifiant<input value={draft.username} minLength={3} maxLength={40} pattern="[a-zA-Z0-9._\-]+" required disabled={pending}
        title="Lettres sans accent, chiffres, point ou tiret" autoCapitalize="none" autoComplete="off"
        onChange={event => setDraft({ ...draft, username: event.target.value })} /></label>
      <label>Rôle<select value={draft.role} disabled={pending} onChange={event => setDraft({ ...draft, role: event.target.value as Role })}>
        {roles.map(role => <option key={role} value={role}>{roleLabels[role]}</option>)}</select></label>
      <label>Mot de passe<input type="password" value={draft.password} minLength={minPassword} maxLength={200} required disabled={pending}
        autoComplete="new-password" onChange={event => setDraft({ ...draft, password: event.target.value })} /></label>
      <p>{roleHints[draft.role]}</p>
      <button className="button button-primary" disabled={pending}>Créer le compte</button>
    </form>
  </section>
  {data && <section className="panel admin-section" aria-labelledby="account-journal-title">
    <header><h2 id="account-journal-title">Journal des comptes</h2></header>
    {data.events.length ? <ol className="admin-journal">{data.events.map(event => <li key={event.id}>
      <time dateTime={event.created_at}>{date.format(new Date(event.created_at))}</time>
      <span>{event.action}</span><small>par {event.author}</small></li>)}</ol>
      : <p>Aucun changement enregistré.</p>}
  </section>}</>
}

export default function AdminPage() {
  return <div className="admin-page"><Services /><Accounts /></div>
}
