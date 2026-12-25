import { useEffect, useRef, useState } from 'react'
import { airflowPost, date, type Execution } from './airflow'

type Workspace = {
  assignee: string | null
  notes: { id: string; author: string; body: string; created_at: string }[]
}
type Handoff = { status: string; facts: string[]; next_step: string; model: string | null }
type IncidentReference = Pick<Execution, 'dag_id' | 'run_id' | 'task_id'>

function HandoffPanel({ incident }: { incident: IncidentReference }) {
  const [handoff, setHandoff] = useState<Handoff | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')

  async function generate() {
    setPending(true)
    setError('')
    setFeedback('')
    try {
      setHandoff(await airflowPost<Handoff>('incidents/handoff', incident))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Impossible de préparer la passation.')
    } finally {
      setPending(false)
    }
  }

  async function copy() {
    if (!handoff) return
    try {
      await navigator.clipboard.writeText([
        handoff.status, ...handoff.facts.map(fact => `• ${fact}`), handoff.next_step, `Dossier ReFlow : ${incident.run_id}`,
      ].join('\n'))
      setFeedback('Résumé copié.')
    } catch {
      setFeedback('Copie indisponible. Tu peux sélectionner le texte du résumé.')
    }
  }

  return <section className="panel dossier-section handoff-panel" aria-labelledby="handoff-title">
    <header>
      <div className="handoff-heading">
        <span className="handoff-mark" aria-hidden="true">✦</span>
        <div><h3 id="handoff-title">Agent de passation</h3>
          <p>Prépare un compte rendu à transmettre à la personne qui reprend le dossier.</p></div>
      </div>
      <button className="button handoff-button" type="button" disabled={pending} onClick={() => void generate()}>
        {pending ? 'Préparation…' : handoff ? 'Actualiser le résumé' : 'Générer le résumé'}
      </button>
    </header>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {handoff && <div className="handoff-result" aria-live="polite" aria-busy={pending}>
      <strong>{handoff.status}</strong>
      <ul>{handoff.facts.map(fact => <li key={fact}>{fact}</li>)}</ul>
      <div className="handoff-next"><span>À transmettre</span><p>{handoff.next_step}</p></div>
      <footer>
        <small>{handoff.model ? `Faits sélectionnés avec ${handoff.model}` : 'Récapitulatif des contrôles enregistrés · Ollama indisponible ou réponse inutilisable'}</small>
        <button className="button button-secondary" type="button" onClick={() => void copy()}>Copier le résumé</button>
      </footer>
      {feedback && <p role="status">{feedback}</p>}
    </div>}
  </section>
}

function TeamPanel({ incident, onRefresh }: { incident: IncidentReference; onRefresh: () => void }) {
  const { dag_id, run_id, task_id } = incident
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [name, setName] = useState('')
  const [author, setAuthor] = useState('')
  const [note, setNote] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [revision, setRevision] = useState(0)
  const noteId = useRef<string>(null)

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const data = await airflowPost<Workspace>('incidents/workspace', { dag_id, run_id, task_id })
        if (active) {
          setWorkspace(data)
          setName(data.assignee ?? '')
        }
      } catch (failure) {
        if (active) setError(failure instanceof Error ? failure.message : 'Suivi d’équipe indisponible.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => { active = false }
  }, [dag_id, run_id, task_id, revision])

  async function save(kind: 'assignment' | 'notes') {
    setSaving(true)
    setError('')
    setFeedback('')
    if (kind === 'notes') noteId.current ??= crypto.randomUUID()
    const fields = kind === 'assignment' ? { assignee: name.trim() || null }
      : { note_id: noteId.current, author: author.trim(), body: note.trim() }
    try {
      const data = await airflowPost<Workspace>(`incidents/${kind}`, { ...incident, ...fields })
      setWorkspace(data)
      if (kind === 'notes') {
        setNote('')
        noteId.current = null
        setFeedback('Note ajoutée.')
      } else {
        setName(data.assignee ?? '')
        setFeedback(data.assignee ? 'Responsable enregistré.' : 'Attribution retirée.')
        onRefresh()
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Enregistrement impossible.')
    } finally {
      setSaving(false)
    }
  }

  return <section className="panel dossier-section team-panel" aria-labelledby="team-title">
    <header className="team-head">
      <h3 id="team-title">Suivi d’équipe</h3>
      {workspace && <span className="team-count">{workspace.notes.length} note{workspace.notes.length > 1 ? 's' : ''}</span>}
    </header>
    {loading && <p role="status">Chargement du suivi…</p>}
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {!loading && !workspace && <button className="button button-secondary" type="button" onClick={() => {
      setError('')
      setLoading(true)
      setRevision(value => value + 1)
    }}>Réessayer</button>}
    {workspace && <div className="team-grid">
      <div className="team-forms">
        <form className="assignment-form" onSubmit={event => { event.preventDefault(); void save('assignment') }}>
          <label>Responsable
            <input value={name} maxLength={80} placeholder="Nom de la personne" disabled={saving}
              onChange={event => setName(event.target.value)} />
          </label>
          <button className="button button-secondary" disabled={saving || name.trim() === (workspace.assignee ?? '')}>
            {name.trim() ? 'Enregistrer' : 'Retirer'}
          </button>
        </form>
        <form className="note-form" onSubmit={event => { event.preventDefault(); void save('notes') }}>
          <label>Nouvelle note
            <textarea value={note} rows={3} maxLength={1000} placeholder="Vérification effectuée ou point à reprendre…" required disabled={saving}
              onChange={event => { setNote(event.target.value); noteId.current = null }} />
          </label>
          <div className="note-form-row">
            <label className="sr-only" htmlFor="note-author">Ton nom</label>
            <input id="note-author" value={author} maxLength={80} required disabled={saving} placeholder="Ton nom"
              onChange={event => { setAuthor(event.target.value); noteId.current = null }} />
            <button className="button button-primary" disabled={saving || !author.trim() || !note.trim()}>Ajouter</button>
          </div>
        </form>
        {feedback && <p role="status" className="team-feedback">{feedback}</p>}
      </div>
      <div className="team-feed">
        {workspace.notes.length > 0 ? <ul className="team-notes">
          {workspace.notes.map(entry => <li key={entry.id}>
            <span className="team-avatar" aria-hidden="true">{entry.author.trim().slice(0, 1).toUpperCase()}</span>
            <div>
              <div className="team-note-head"><strong>{entry.author}</strong>
                <time dateTime={entry.created_at}>{date.format(new Date(entry.created_at))}</time></div>
              <p>{entry.body}</p>
            </div>
          </li>)}
        </ul> : <p className="team-empty">Aucune note pour l’instant. Consigne ici les vérifications et les décisions de l’équipe.</p>}
      </div>
    </div>}
  </section>
}

export { HandoffPanel, TeamPanel }
