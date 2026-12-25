import { createContext, useContext, useState, type FormEvent, type KeyboardEvent } from 'react'
import Brand from './Brand'
import PipelineFlow from './PipelineFlow'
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
  const [visible, setVisible] = useState(false)
  const [capsLock, setCapsLock] = useState(false)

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

  function checkCapsLock(event: KeyboardEvent<HTMLInputElement>) {
    setCapsLock(event.getModifierState('CapsLock'))
  }

  return <div className="landing login-page">
    <header className="login-header">
      <a className="landing-brand" href="#accueil" aria-label="ReFlow, retour à l’accueil"><Brand size={28} /></a>
      <ThemeToggle />
    </header>
    <main className="login-main">
      <p className="login-pitch">Chaque flux mène<br /><span>à une décision.</span></p>
      <PipelineFlow />
      <form className="login-card" onSubmit={submit} aria-busy={pending} data-error={error ? true : undefined}>
        <div><h1>Connexion</h1><p>Accède au suivi des clôtures bancaires.</p></div>
        <label>Identifiant
          <input value={username} autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus required maxLength={40}
            disabled={pending} onChange={event => setUsername(event.target.value)} />
        </label>
        <div className="login-field">
          <label htmlFor="login-password">Mot de passe</label>
          <div className="login-password">
            <input id="login-password" type={visible ? 'text' : 'password'} value={password} autoComplete="current-password"
              required maxLength={200} disabled={pending} aria-describedby={capsLock ? 'login-caps' : undefined}
              onChange={event => setPassword(event.target.value)} onKeyDown={checkCapsLock} onKeyUp={checkCapsLock}
              onBlur={() => setCapsLock(false)} />
            <button type="button" aria-pressed={visible} aria-label="Afficher le mot de passe"
              onClick={() => setVisible(value => !value)}>{visible ? 'Masquer' : 'Afficher'}</button>
          </div>
          {capsLock && <small id="login-caps" role="status">Verrouillage des majuscules activé.</small>}
        </div>
        {error && <p className="login-error" role="alert">{error}</p>}
        <button className="landing-action" disabled={pending}>
          {pending ? 'Connexion…' : <>Se connecter <span aria-hidden="true">→</span></>}
        </button>
        <small>Pas de compte ? Demande à ton admin.</small>
      </form>
    </main>
  </div>
}
