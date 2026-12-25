import { useEffect, useRef, useState } from 'react'
import { useRights, useUser } from './auth'
import { airflowPost, date, decisionLabels, type AssignmentRequest, type Execution, type IncidentDecision } from './airflow'

type AssignmentEvent = AssignmentRequest & { action: 'requested' | 'accepted' | 'refused' | 'cancelled' | 'taken' | 'released' }
type Reply = 'accepted' | 'refused' | 'cancelled' | 'released'
type Workspace = {
  assignee: string | null
  request: AssignmentRequest | null
  history: AssignmentEvent[]
  team: string[]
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

const replyFeedback: Record<Reply, string> = {
  accepted: 'Tu es maintenant en charge.', refused: 'Demande refusée.',
  cancelled: 'Demande annulée.', released: 'Prise en charge retirée.',
}

function assignmentText({ action, assignee, author }: AssignmentEvent) {
  const by = author === assignee ? '' : ` par ${author}`
  switch (action) {
    case 'requested': return `${author} a demandé à ${assignee}`
    case 'accepted': return `${assignee} a accepté`
    case 'refused': return `${assignee} a refusé`
    case 'cancelled': return `Demande à ${assignee} annulée${by}`
    case 'taken': return `${assignee} a pris l’incident en charge`
    case 'released': return `${assignee} n’est plus en charge${by && ` : retrait${by}`}`
  }
}

function TeamPanel({ incident, onRefresh }: { incident: IncidentReference; onRefresh: () => void }) {
  const { dag_id, run_id, task_id } = incident
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [name, setName] = useState('')
  const user = useUser()
  const { operate, approve } = useRights()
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

  async function send(path: string, fields: object, done: (data: Workspace) => void) {
    setSaving(true)
    setError('')
    setFeedback('')
    try {
      const data = await airflowPost<Workspace>(`incidents/${path}`, { ...incident, ...fields })
      setWorkspace(data)
      done(data)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Enregistrement impossible.')
    } finally {
      setSaving(false)
    }
  }

  const assign = (assignee: string) => send('assignment', { assignee }, data => {
    setName('')
    setFeedback(data.request ? `Demande enregistrée. ${assignee} doit l’accepter.` : 'Tu es maintenant en charge.')
    onRefresh()
  })
  const reply = (action: Reply) => send('assignment/reply', { action }, () => {
    setFeedback(replyFeedback[action])
    onRefresh()
  })
  const addNote = () => {
    noteId.current ??= crypto.randomUUID()
    return send('notes', { note_id: noteId.current, body: note.trim() }, () => {
      setNote('')
      noteId.current = null
      setFeedback('Note ajoutée.')
    })
  }

  const owner = workspace?.assignee ?? null
  const request = workspace?.request ?? null
  const others = workspace?.team.filter(member =>
    member !== user.name && member !== owner && member !== request?.assignee) ?? []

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
    {workspace && <div className="assignment-state">
      <p><strong>{owner ? `Pris en charge par ${owner}` : 'Personne n’est en charge'}</strong>
        {operate && owner && (owner === user.name || approve) && <button className="link-button" type="button" disabled={saving}
          onClick={() => void reply('released')}>{owner === user.name ? 'Ne plus m’en occuper' : 'Retirer'}</button>}</p>
      {request && <div className="assignment-request">
        <p>{request.assignee === user.name
          ? <><strong>{request.author} te demande de prendre cet incident en charge.</strong> Tu peux refuser.</>
          : <><strong>En attente de l’accord de {request.assignee}</strong> · demandé par {request.author}</>}
          <time dateTime={request.created_at}>{date.format(new Date(request.created_at))}</time></p>
        {operate && request.assignee === user.name && <div>
          <button className="button button-primary" type="button" disabled={saving} onClick={() => void reply('accepted')}>Accepter</button>
          <button className="button button-secondary" type="button" disabled={saving} onClick={() => void reply('refused')}>Refuser</button>
        </div>}
        {operate && request.assignee !== user.name && (request.author === user.name || approve) &&
          <button className="link-button" type="button" disabled={saving} onClick={() => void reply('cancelled')}>Annuler la demande</button>}
      </div>}
      {workspace.history.length > 0 && <details>
        <summary>Historique ({workspace.history.length})</summary>
        <ol>{workspace.history.map((event, index) => <li key={workspace.history.length - index}>
          <time dateTime={event.created_at}>{date.format(new Date(event.created_at))}</time> {assignmentText(event)}</li>)}</ol>
      </details>}
    </div>}
    {workspace && <div className="team-grid">
      {operate ? <div className="team-forms">
        {owner !== user.name && request?.assignee !== user.name && <button className="button button-secondary" type="button"
          disabled={saving} onClick={() => void assign(user.name)}>Je m’en occupe</button>}
        {others.length > 0 && <form className="assignment-form" onSubmit={event => { event.preventDefault(); void assign(name) }}>
          <label>Demander à une autre personne
            <select value={name} disabled={saving} required onChange={event => setName(event.target.value)}>
              <option value="">Choisir…</option>
              {others.map(member => <option key={member}>{member}</option>)}
            </select>
          </label>
          <button className="button button-secondary" disabled={saving || !name}>Demander</button>
        </form>}
        <form className="note-form" onSubmit={event => { event.preventDefault(); void addNote() }}>
          <label>Nouvelle note
            <textarea value={note} rows={3} maxLength={1000} placeholder="Vérification effectuée ou point à reprendre…" required disabled={saving}
              onChange={event => { setNote(event.target.value); noteId.current = null }} />
          </label>
          <div className="note-form-row">
            <span className="role-note">Au nom de {user.name}</span>
            <button className="button button-primary" disabled={saving || !note.trim()}>Ajouter</button>
          </div>
        </form>
        {feedback && <p role="status" className="team-feedback">{feedback}</p>}
      </div> : <p className="role-note">Ton rôle permet de lire le suivi, pas de le modifier.</p>}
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

/** Clôt un incident, ou le rouvre s’il est déjà clos. */
function DecisionPanel({ incident, decision, recovering, onRefresh }: {
  incident: IncidentReference; decision: IncidentDecision | null; recovering: boolean; onRefresh: () => void
}) {
  const user = useUser()
  const { approve } = useRights()
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const decisionId = useRef<string>(null)
  const ready = !saving && !!reason.trim()

  async function decide(outcome: IncidentDecision['outcome'] | 'reopened') {
    setSaving(true)
    setError('')
    decisionId.current ??= crypto.randomUUID()
    try {
      await airflowPost('incidents/decision', {
        ...incident, decision_id: decisionId.current, outcome, reason: reason.trim(),
      })
      setReason('')
      onRefresh()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Enregistrement impossible.')
    } finally {
      decisionId.current = null
      setSaving(false)
    }
  }

  return <section id="final-decision" tabIndex={-1} aria-labelledby="decision-title"
    className="panel dossier-section dossier-decision team-panel" data-tone={decision ? 'ok' : undefined}>
    <header>
      <span className="dossier-decision-icon" aria-hidden="true">{decision ? '✓' : '…'}</span>
      <div>
        <h3 id="decision-title">{decision ? `Incident ${decisionLabels[decision.outcome].toLowerCase()}` : 'Décision finale'}</h3>
        <p>{decision ? decision.reason
          : recovering ? 'Une reprise est en cours. La décision sera possible après son résultat.'
          : '« Résolu » si le problème est traité, « Rejeté » si la clôture est abandonnée. La décision est gardée dans le journal d’audit.'}</p>
      </div>
    </header>
    {decision && <dl className="dossier-facts">
      <div><dt>Décidé par</dt><dd>{decision.author}</dd></div>
      <div><dt>Le</dt><dd>{date.format(new Date(decision.created_at))}</dd></div>
    </dl>}
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {!recovering && !approve && <p className="role-note">Seule une personne responsable peut {decision ? 'rouvrir' : 'clore'} cet incident.</p>}
    {!recovering && approve && <form className="note-form" onSubmit={event => event.preventDefault()}>
      <label>{decision ? 'Motif de la réouverture' : 'Motif'}
        <textarea value={reason} rows={2} maxLength={1000} disabled={saving}
          placeholder={decision ? 'Pourquoi reprendre cet incident ?' : 'Ce qui a été fait ou décidé…'}
          onChange={event => setReason(event.target.value)} />
      </label>
      <div className="note-form-row">
        <span className="role-note">Au nom de {user.name}</span>
        {decision ? <button type="button" className="button button-secondary" disabled={!ready} onClick={() => void decide('reopened')}>Rouvrir</button> : <>
          <button type="button" className="button button-secondary" disabled={!ready} onClick={() => void decide('rejected')}>Rejeter</button>
          <button type="button" className="button button-primary" disabled={!ready} onClick={() => void decide('resolved')}>Marquer résolu</button>
        </>}
      </div>
    </form>}
  </section>
}

export { DecisionPanel, HandoffPanel, TeamPanel }
