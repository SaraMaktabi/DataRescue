import { useEffect, useState } from 'react'

export type Theme = 'light' | 'dark'
const storageKey = 'reflow-theme'

function initialTheme(): Theme {
  const stored = localStorage.getItem(storageKey)
  // Clair par défaut ; le mode sombre est un choix explicite de l'utilisateur.
  return stored === 'dark' ? 'dark' : 'light'
}

/** Thème partagé par l'accueil et le tableau de bord, mémorisé dans le navigateur. */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : initialTheme())
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem(storageKey, theme)
  }, [theme])
  return [theme, () => setTheme(current => current === 'dark' ? 'light' : 'dark')] as const
}

export function ThemeToggle({ className = '' }: { className?: string }) {
  const [theme, toggle] = useTheme()
  const dark = theme === 'dark'
  return <button type="button" className={`theme-toggle ${className}`} onClick={toggle}
    aria-label={dark ? 'Activer le mode clair' : 'Activer le mode sombre'} title={dark ? 'Mode clair' : 'Mode sombre'}>
    <svg className="theme-toggle-sun" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2" />
      <path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" /></svg>
    <svg className="theme-toggle-moon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z" /></svg>
  </button>
}
