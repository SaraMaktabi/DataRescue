import { useState, type CSSProperties } from 'react'
import { number, type Execution } from './airflow'

const dayInMilliseconds = 86_400_000
const calendarDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit',
})
const shortDay = new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'short' })
const fullDay = new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })
const weekday = new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', weekday: 'short' })
const percent = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 0 })
const periods = [7, 14] as const

export default function OverviewActivity({ rows }: { rows: Execution[] }) {
  const [period, setPeriod] = useState<(typeof periods)[number]>(7)
  const [selectedDay, setSelectedDay] = useState<number | null>(null)
  const [hoverDay, setHoverDay] = useState<number | null>(null)
  const [showTable, setShowTable] = useState(false)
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
  const focusDay = hoverDay ?? selectedDay
  const active = days.find(entry => entry.day === focusDay) ?? days[days.length - 1]
  const maximum = Math.max(1, ...days.map(entry => entry.success + entry.failed))
  const step = Math.max(1, Math.ceil(maximum / 4))
  const scale = step * 4
  const totalSuccess = days.reduce((sum, entry) => sum + entry.success, 0)
  const totalFailed = days.reduce((sum, entry) => sum + entry.failed, 0)
  const total = totalSuccess + totalFailed
  const activeDays = days.filter(entry => entry.success + entry.failed > 0).length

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
      <dl className="activity-kpis">
        <div><dt>Contrôles</dt><dd>{number.format(total)}</dd><small>sur {activeDays} jour{activeDays > 1 ? 's' : ''} actif{activeDays > 1 ? 's' : ''}</small></div>
        <div data-series="success"><dt><i aria-hidden="true" />Réussis</dt><dd>{number.format(totalSuccess)}</dd>
          <small>{total ? percent.format(totalSuccess / total) : '—'} du total</small></div>
        <div data-series="failed"><dt><i aria-hidden="true" />Échecs</dt><dd>{number.format(totalFailed)}</dd>
          <small>{total ? percent.format(totalFailed / total) : '—'} du total</small></div>
      </dl>

      <div className="activity-chart" onMouseLeave={() => setHoverDay(null)}>
        <div className="activity-axis" aria-hidden="true">
          {[4, 3, 2, 1, 0].map(tick => <span key={tick}>{number.format(step * tick)}</span>)}
        </div>
        <ol className="activity-bars" style={{ '--days': period } as CSSProperties} data-focus={focusDay !== null}>
          {days.map(({ day, success, failed }, index) => {
            const count = success + failed
            const isActive = active.day === day
            return <li key={day} data-active={isActive} data-empty={count === 0}>
              <button type="button" aria-pressed={selectedDay === day}
                aria-label={`${fullDay.format(day)} : ${success} réussis, ${failed} en échec`}
                onClick={() => setSelectedDay(selectedDay === day ? null : day)}
                onMouseEnter={() => setHoverDay(day)} onFocus={() => setHoverDay(day)} onBlur={() => setHoverDay(null)}>
                <span className="activity-stack" aria-hidden="true" style={{ height: `${count / scale * 100}%` }}>
                  {failed > 0 && <span data-series="failed" style={{ flexGrow: failed }} />}
                  {success > 0 && <span data-series="success" style={{ flexGrow: success }} />}
                </span>
                {count === 0 && <span className="activity-zero" aria-hidden="true" />}
                {isActive && count > 0 && <span className="activity-total" aria-hidden="true"
                  style={{ bottom: `${count / scale * 100}%` }}>{count}</span>}
                {hoverDay === day && <span className="activity-tip" role="tooltip"
                  data-side={index > period / 2 ? 'left' : 'right'}
                  style={{ bottom: `max(0px, min(calc(${count / scale * 100}% - 20px), calc(100% - 96px)))` }}>
                  <strong>{weekday.format(day)} {fullDay.format(day)}</strong>
                  <span data-series="success"><i />Réussis<b>{success}</b></span>
                  <span data-series="failed"><i />Échecs<b>{failed}</b></span>
                  <small>{count ? `Taux de réussite ${percent.format(success / count)}` : 'Aucun contrôle ce jour'}</small>
                </span>}
              </button>
              <span className="activity-day" aria-hidden="true">
                {(index === 0 || index === period - 1 || (period === 7 ? index % 2 === 0 && index < 5 : index % 4 === 0))
                  ? shortDay.format(day) : ''}
              </span>
            </li>
          })}
        </ol>
      </div>

      <footer className="activity-foot">
        <p className="activity-readout" role="status">
          <strong>{fullDay.format(active.day)}</strong>
          <span data-series="success"><i aria-hidden="true" />{number.format(active.success)} réussis</span>
          <span data-series="failed"><i aria-hidden="true" />{number.format(active.failed)} en échec</span>
        </p>
        <button type="button" className="activity-table-toggle" aria-expanded={showTable} onClick={() => setShowTable(value => !value)}>
          {showTable ? 'Masquer le tableau' : 'Voir en tableau'}
        </button>
      </footer>
      {showTable && <table className="activity-table">
        <caption className="sr-only">Contrôles Silver par jour</caption>
        <thead><tr><th scope="col">Jour</th><th scope="col">Réussis</th><th scope="col">Échecs</th><th scope="col">Taux</th></tr></thead>
        <tbody>{days.filter(entry => entry.success + entry.failed > 0).map(entry => <tr key={entry.day}>
          <th scope="row">{fullDay.format(entry.day)}</th><td>{entry.success}</td><td>{entry.failed}</td>
          <td>{percent.format(entry.success / (entry.success + entry.failed))}</td>
        </tr>)}</tbody>
      </table>}
    </> : <p className="overview-empty">L’activité s’affichera après le premier contrôle Silver terminé.</p>}
  </section>
}
