import type { ReactNode } from 'react'

const paths: Record<string, ReactNode> = {
  '#supervision': <><rect x="3" y="3" width="7.5" height="9" rx="2" /><rect x="13.5" y="3" width="7.5" height="5" rx="2" /><rect x="13.5" y="11" width="7.5" height="10" rx="2" /><rect x="3" y="15" width="7.5" height="6" rx="2" /></>,
  '#atelier-cloture': <><path d="M4 20h16" /><path d="M6 16l9.5-9.5a2.1 2.1 0 013 3L9 19H6z" /><path d="M13.5 8.5l3 3" /></>,
  '#reception': <><path d="M3 13l2.6-7.2A2 2 0 017.5 4.5h9a2 2 0 011.9 1.3L21 13v5a2 2 0 01-2 2H5a2 2 0 01-2-2z" /><path d="M3 13h5l1.5 2.5h5L16 13h5" /></>,
  '#incidents': <><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2z" /><path d="M12 11v3M12 16.5v.01" /></>,
  '#journal': <><path d="M6 3h10l3 3v15H6z" /><path d="M9.5 9h6M9.5 13h6M9.5 17h3.5" /><path d="M6 3v18" /></>,
  '#admin': <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6" /><path d="M16 4.8a3.5 3.5 0 010 6.4M18.5 14.6c1.9.9 3 2.8 3 5.4" /></>,
  '#airflow': <><circle cx="12" cy="12" r="2.2" /><path d="M12 9.8C12 6 13.5 3 16 3c2 0 3 1.6 3 3 0 3-4 4.5-7 5.8M14.2 12C18 12 21 13.5 21 16c0 2-1.6 3-3 3-3 0-4.5-4-5.8-7M12 14.2C12 18 10.5 21 8 21c-2 0-3-1.6-3-3 0-3 4-4.5 7-5.8M9.8 12C6 12 3 10.5 3 8c0-2 1.6-3 3-3 3 0 4.5 4 5.8 7" /></>,
  '#pipeline-cloture': <><circle cx="5" cy="6" r="2" /><circle cx="19" cy="6" r="2" /><circle cx="12" cy="18" r="2" /><path d="M7 6h10M6.2 7.7l4.6 8.6M17.8 7.7l-4.6 8.6" /></>,
  accueil: <><path d="M4 11l8-7 8 7v8a1.5 1.5 0 01-1.5 1.5h-13A1.5 1.5 0 014 19z" /><path d="M9.5 20.5V14h5v6.5" /></>,
  quitter: <><path d="M10 4H6a2 2 0 00-2 2v12a2 2 0 002 2h4" /><path d="M15 8l4 4-4 4M19 12H9.5" /></>,
}

export function NavIcon({ page }: { page: string }) {
  return <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true">{paths[page]}</svg>
}
