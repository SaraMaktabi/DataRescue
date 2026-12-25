import { apiFetch } from './auth'
import { useEffect, useState, type CSSProperties } from 'react'
import { taskNames } from './airflow'
import './impact-graph.css'

type Layer = 'source' | 'bronze' | 'silver' | 'gold' | 'report'
type Lineage = {
  nodes: { id: string; layer: Layer }[]
  edges: [string, string][]
  origin: string[]
  downstream: string[]
  upstream: string[]
  blocked: string[]
}
type State = 'origin' | 'impact' | 'blocked' | 'healthy' | 'idle'

const layers: { id: Layer; label: string }[] = [
  { id: 'source', label: 'Sources' }, { id: 'bronze', label: 'Bronze' }, { id: 'silver', label: 'Silver' },
  { id: 'gold', label: 'Gold' }, { id: 'report', label: 'Rapports' },
]

const tableNames: Record<string, string> = {
  'source.transactions_csv': 'Transactions CSV',
  'source.cards_csv': 'Cartes CSV',
  'source.users_csv': 'Clients CSV',
  'bronze.transactions': 'Transactions brutes',
  'silver.transactions': 'Transactions nettoyées',
  'gold.daily_account_summary': 'Soldes des comptes',
  'gold.daily_merchant_summary': 'Agrégats marchands',
  'gold.reconciliation_check': 'Réconciliation',
  'reports.daily_account_summary': 'Rapport comptes',
  'reports.daily_merchant_summary': 'Rapport marchands',
  'reports.reconciliation_check': 'Rapport réconciliation',
}

const stateLabels: Record<State, string> = {
  origin: 'Origine de la panne', impact: 'Touchée en aval', blocked: 'Publication gelée',
  healthy: 'Saine en amont', idle: 'Hors du rayon',
}

const W = 1100, H = 330, NODE_W = 196, NODE_H = 50, LANE_PAD = 8
const columnX = (index: number) => 24 + index * ((W - 48 - NODE_W) / (layers.length - 1))

function plural(count: number, one: string, many: string) {
  return `${count} ${count > 1 ? many : one}`
}

export default function ImpactGraph({ taskId, rule }: { taskId: string; rule?: string }) {
  const [graph, setGraph] = useState<Lineage | null>(null)
  const [failed, setFailed] = useState(false)
  const [focus, setFocus] = useState<string | null>(null)

  useEffect(() => {
    const request = new AbortController()
    const query = new URLSearchParams({ task_id: taskId, ...(rule ? { rule } : {}) })
    setGraph(null)
    setFailed(false)
    apiFetch(`/api/lineage?${query}`, { signal: request.signal })
      .then(response => { if (!response.ok) throw new Error(); return response.json() as Promise<Lineage> })
      .then(setGraph)
      .catch(() => { if (!request.signal.aborted) setFailed(true) })
    return () => request.abort()
  }, [taskId, rule])

  if (failed) return null
  if (!graph) return <section className="panel impact impact-loading" aria-busy="true">
    <span className="impact-skeleton" /><span className="impact-skeleton impact-skeleton-wide" />
  </section>

  const stateOf = (id: string): State => graph.origin.includes(id) ? 'origin'
    : graph.downstream.includes(id) ? 'impact' : graph.blocked.includes(id) ? 'blocked'
    : graph.upstream.includes(id) ? 'healthy' : 'idle'

  const position = new Map<string, { x: number; y: number; column: number }>()
  layers.forEach((layer, column) => {
    const inLayer = graph.nodes.filter(node => node.layer === layer.id)
    const gap = (H - 40 - inLayer.length * NODE_H) / (inLayer.length + 1)
    inLayer.forEach((node, row) => position.set(node.id, {
      x: columnX(column), y: 34 + gap + row * (NODE_H + gap), column,
    }))
  })
  const originColumn = Math.min(...graph.origin.map(id => position.get(id)?.column ?? 0))
  const origin = graph.origin[0]
  const originName = taskNames[taskId] ?? taskId
  const affected = graph.downstream.length + graph.blocked.length

  const edgeState = (source: string, target: string) => {
    const from = stateOf(source), to = stateOf(target)
    if ((from === 'origin' || from === 'impact') && to === 'impact') return 'impact'
    if (from === 'healthy' && (to === 'healthy' || to === 'origin')) return 'healthy'
    return 'idle'
  }
  const highlighted = (id: string) => !focus || focus === id ||
    graph.edges.some(([a, b]) => (a === focus && b === id) || (b === focus && a === id))

  return <section className="panel impact" aria-labelledby="impact-title">
    <header className="impact-head">
      <div>
        <span className="impact-kicker"><i aria-hidden="true" />Rayon d’impact</span>
        <h3 id="impact-title">{origin
          ? affected ? <>La panne de <em>{originName}</em> touche {plural(affected, 'table', 'tables')} en aval</>
            : <>La panne de <em>{originName}</em> reste contenue</>
          : <>Graphe de lignage du pipeline</>}</h3>
        <p>{origin
          ? 'Ces tables dépendent de la table en échec : elles doivent être revérifiées avant toute publication.'
          : 'Cette tâche n’écrit dans aucune table suivie par le lignage.'}</p>
      </div>
      <dl className="impact-counts">
        <div data-state="origin"><dt>Origine</dt><dd>{graph.origin.length}</dd></div>
        <div data-state="impact"><dt>Touchées</dt><dd>{graph.downstream.length}</dd></div>
        {graph.blocked.length > 0 && <div data-state="blocked"><dt>Gelées</dt><dd>{graph.blocked.length}</dd></div>}
        <div data-state="healthy"><dt>Saines</dt><dd>{graph.upstream.length}</dd></div>
      </dl>
    </header>

    <div className="impact-canvas">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Graphe de lignage : ${graph.origin.map(id => tableNames[id]).join(', ') || 'aucune origine'} en échec`}>
        {layers.map((layer, column) => <g key={layer.id} className="impact-lane">
          <rect x={columnX(column) - LANE_PAD} y={4} width={NODE_W + LANE_PAD * 2} height={H - 8} rx={16} />
          <text x={columnX(column) + NODE_W / 2} y={24} textAnchor="middle">{layer.label}</text>
        </g>)}
        {graph.edges.map(([source, target]) => {
          const a = position.get(source), b = position.get(target)
          if (!a || !b) return null
          const x1 = a.x + NODE_W, y1 = a.y + NODE_H / 2, x2 = b.x, y2 = b.y + NODE_H / 2, mid = (x1 + x2) / 2
          const state = edgeState(source, target)
          return <path key={`${source}-${target}`} className="impact-edge" data-state={state}
            data-dim={!highlighted(source) || !highlighted(target) ? '' : undefined}
            style={{ '--d': `${Math.max(0, a.column - originColumn) * 0.28}s` } as CSSProperties}
            d={`M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`} />
        })}
        {graph.nodes.map(node => {
          const p = position.get(node.id)
          if (!p) return null
          const state = stateOf(node.id)
          const delay = state === 'impact' || state === 'blocked' ? (p.column - originColumn) * 0.28 : 0
          return <g key={node.id} className="impact-node" data-state={state} tabIndex={0}
            data-dim={highlighted(node.id) ? undefined : ''}
            style={{ '--d': `${delay}s` } as CSSProperties}
            transform={`translate(${p.x} ${p.y})`}
            onMouseEnter={() => setFocus(node.id)} onMouseLeave={() => setFocus(null)}
            onFocus={() => setFocus(node.id)} onBlur={() => setFocus(null)}>
            <title>{`${tableNames[node.id] ?? node.id} · ${stateLabels[state]}`}</title>
            {state === 'origin' && <rect className="impact-pulse" width={NODE_W} height={NODE_H} rx={13} />}
            <rect className="impact-box" width={NODE_W} height={NODE_H} rx={13} />
            <circle className="impact-dot" cx={17} cy={NODE_H / 2} r={5} />
            <text className="impact-name" x={31} y={21}>{tableNames[node.id] ?? node.id}</text>
            <text className="impact-id" x={31} y={37}>{node.id.split('.').slice(1).join('.')}</text>
          </g>
        })}
      </svg>
    </div>

    <footer className="impact-foot">
      <ul className="impact-legend" aria-label="Légende">
        {(['origin', 'impact', 'blocked', 'healthy', 'idle'] as State[])
          .filter(state => state !== 'blocked' || graph.blocked.length)
          .map(state => <li key={state} data-state={state}><i aria-hidden="true" />{stateLabels[state]}</li>)}
      </ul>
      {affected > 0 && <p className="impact-todo">
        <strong>À revérifier :</strong> {[...graph.downstream, ...graph.blocked].map(id => tableNames[id] ?? id).join(' · ')}
      </p>}
    </footer>
  </section>
}
