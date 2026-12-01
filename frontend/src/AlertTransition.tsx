import { useEffect, useRef, type CSSProperties } from 'react'

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const ease = (value: number) => value * value * (3 - 2 * value)

export default function AlertTransition() {
  const trackRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!trackRef.current || !sceneRef.current) return
    const track = trackRef.current
    const scene = sceneRef.current
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame: number | undefined

    function update() {
      frame = undefined
      if (reducedMotion.matches) return
      const distance = Math.max(1, track.offsetHeight - scene.offsetHeight)
      const progress = clamp(-track.getBoundingClientRect().top / distance)
      const push = ease(clamp((progress - .07) / .69))
      const reveal = ease(clamp((progress - .76) / .22))
      scene.style.setProperty('--push', String(push))
      scene.style.setProperty('--reveal', String(reveal))
      scene.toggleAttribute('data-revealed', reveal >= .7)
    }

    function schedule() {
      if (frame === undefined) frame = window.requestAnimationFrame(update)
    }

    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    reducedMotion.addEventListener('change', schedule)
    update()
    return () => {
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      reducedMotion.removeEventListener('change', schedule)
      if (frame !== undefined) window.cancelAnimationFrame(frame)
    }
  }, [])

  return <div className="alert-scroll" ref={trackRef}>
    <div className="alert-scene" ref={sceneRef}>
      <figure className="alert-feature">
        <img src="/alert-prevyn-transparent.png"
          alt="Une main dans des reflets rouges. Repérez le signal. Comprenez l’alerte. Analyse des alertes · Prevyn."
          loading="lazy" width="1672" height="941" />
        <div className="alert-pressure" aria-hidden="true">
          {Array.from({ length: 7 }, (_, index) => <i key={index} style={{ '--offset': index - 3 } as CSSProperties} />)}
        </div>
      </figure>
      <section className="alert-reveal" aria-labelledby="alert-reveal-title">
        <div>
          <p className="landing-kicker">Supervision</p>
          <h2 id="alert-reveal-title">Que s’est-il réellement passé&nbsp;?</h2>
          <p>Comparez le risque prédit au résultat Airflow et consultez le diagnostic et les décisions de reprise.</p>
          <a className="landing-action" href="#supervision">Explorer les résultats</a>
        </div>
      </section>
    </div>
  </div>
}
