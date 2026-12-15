import { useState, type CSSProperties } from 'react'
import { number, type Execution } from './airflow'

const dayInMilliseconds = 86_400_000
const calendarDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit',
})
const shortDay = new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'short' })
const fullDay = new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })
const periods = [7, 14] as const

export default function OverviewActivity({ rows }: { rows: Execution[] }) {
  const [period, setPeriod] = useState<(typeof periods)[number]>(7)
  const [selectedDay, setSelectedDay] = useState<number | null>(null)
  const history = new Map<number, { success: number; failed: number }>()
  let latestDay = Number.NEGATIVE_INFINITY
  for (const { result } of rows) {
    if (!result) continue
    const timestamp = Date.parse(result.ended_at ?? result.collected_at)
    if (!Number.isFinite(timestamp)) continue
    const day = Date.parse(calendarDay.format(timestamp))
    const counts = history.get(day) ?? { success: 0, failed: 0 }
    counts[result.status]++
    history.set(day, counts)
    latestDay = Math.max(latestDay, day)
  }

  const days = Array.from({ length: period }, (_, index) => {
    const day = latestDay - (period - index - 1) * dayInMilliseconds
    return { day, ...(history.get(day) ?? { success: 0, failed: 0 }) }
  })
  const active = days.find(entry => entry.day === selectedDay) ?? days[days.length - 1]
  const maximum = Math.max(...days.map(entry => entry.success + entry.failed))
  const step = Math.max(1, Math.ceil(maximum / 4))
  const scale = step * 4

  return <section className="panel overview-panel overview-activity" aria-labelledby="activity-title">
    <header className="section-heading overview-chart-header">
      <div>
        <h2 id="activity-title">Activité des contrôles Silver</h2>
        <p>{history.size ? `${shortDay.format(days[0].day)} – ${fullDay.format(latestDay)}` : 'Résultats du nettoyage des données'}</p>
      </div>
      {history.size > 0 && <div className="segmented-control overview-period" role="group" aria-label="Période avant le dernier résultat">
        {periods.map(length => <button key={length} type="button" aria-pressed={period === length}
          onClick={() => { setPeriod(length); setSelectedDay(null) }}>{length} jours</button>)}
      </div>}
    </header>
    {history.size ? <>
      <div className="activity-legend">
        <span data-series="success">Réussis</span><span data-series="failed">Échecs</span>
      </div>
      <div className="activity-chart">
        <div className="activity-axis" aria-hidden="true">
          {[4, 3, 2, 1, 0].map(tick => <span key={tick}>{number.format(step * tick)}</span>)}
        </div>
        <ol className="activity-bars" style={{ '--days': period } as CSSProperties}>
          {days.map(({ day, success, failed }, index) => <li key={day}>
            <button type="button" aria-pressed={active.day === day}
              aria-label={`${fullDay.format(day)} : ${success} réussis, ${failed} en échec`}
              onClick={() => setSelectedDay(day)}>
              <span className="activity-stack" aria-hidden="true">
                <span data-series="failed" style={{ height: `${failed / scale * 100}%` }} />
                <span data-series="success" data-top={failed === 0} style={{ height: `${success / scale * 100}%` }} />
              </span>
            </button>
            <span className="activity-day" aria-hidden="true">
              {(index === 0 || index === period - 1 || (period === 7 ? index % 2 === 0 && index < 5 : index % 4 === 0))
                ? shortDay.format(day) : ''}
            </span>
          </li>)}
        </ol>
      </div>
      <p className="activity-readout" role="status">
        <strong>{fullDay.format(active.day)}</strong>
        <span>{number.format(active.success)} réussis</span>
        <span>{number.format(active.failed)} en échec</span>
      </p>
    </> : <p className="overview-empty">L’activité s’affichera après le premier contrôle Silver terminé.</p>}
  </section>
}
