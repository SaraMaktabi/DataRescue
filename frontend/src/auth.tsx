import { createContext, useContext, useState, type FormEvent } from 'react'
import Brand from './Brand'
import { ThemeToggle } from './theme'
import './auth.css'

export type Role = 'operator' | 'manager' | 'admin'
export type User = { username: string; name: string; role: Role }

export const roleLabels: Record<Role, string> = { operator: 'Opérateur', manager: 'Responsable', admin: 'Admin' }
export const roleHints: Record<Role, string> = {
  operator: 'Lance les clôtures et teste les correctifs.',
  manager: 'Approuve les reprises et clôt les incidents.',
  admin: 'Gère les comptes et vérifie les services.',
}

const expired = 'reflow-session-expired'
const UserContext = createContext<User | null>(null)
export const UserProvider = UserContext.Provider

export function useUser() {
  const user = useContext(UserContext)
  if (!user) throw new Error('Aucune personne connectée.')
  return user
}

/** Droits affichés. Le serveur vérifie chaque action de son côté. */
export function useRights() {
  const { role } = useUser()
  return { operate: role !== 'admin', approve: role === 'manager', administer: role === 'admin' }
}

/** fetch qui renvoie à la connexion quand la session a expiré. */
export async function apiFetch(input: string, init?: RequestInit) {
  const response = await fetch(input, init)
  if (response.status === 401) window.dispatchEvent(new Event(expired))
  return response
}

export function onSessionExpired(listener: () => void) {
  window.addEventListener(expired, listener)
  return () => window.removeEventListener(expired, listener)
}

export async function apiJson<T>(path: string, body?: object): Promise<T> {
  const response = await apiFetch(path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new Error(typeof data?.detail === 'string' ? data.detail : 'La demande a échoué.')
  return data
}

export function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    setPending(true)
    setError('')
    try {
      onLogin(await apiJson<User>('/api/auth/login', { username, password }))
    } catch (failure) {
      setPassword('')
      setError(failure instanceof Error ? failure.message : 'Connexion impossible.')
      setPending(false)
    }
  }

  return <div className="app login-page">
    <main className="login-main">
      <form className="panel login-card" onSubmit={submit}>
        <a href="#accueil" aria-label="ReFlow, retour à l’accueil"><Brand size={30} /></a>
        <div><h1>Connexion</h1><p>Accède au suivi des clôtures avec ton compte.</p></div>
        <label>Identifiant
          <input value={username} autoComplete="username" autoCapitalize="none" autoFocus required maxLength={40}
            disabled={pending} onChange={event => setUsername(event.target.value)} />
        </label>
        <label>Mot de passe
          <input type="password" value={password} autoComplete="current-password" required maxLength={200}
            disabled={pending} onChange={event => setPassword(event.target.value)} />
        </label>
        {error && <p className="notice notice-error" role="alert">{error}</p>}
        <button className="button button-primary" disabled={pending}>{pending ? 'Connexion…' : 'Se connecter'}</button>
        <small>Les comptes sont créés par l’admin.</small>
      </form>
      <ThemeToggle className="login-theme" />
    </main>
  </div>
}
