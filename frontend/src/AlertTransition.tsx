export default function AlertTransition() {
  return <section className="landing-panel alert-scene" id="alertes" aria-labelledby="alert-reveal-title">
    <figure className="alert-feature">
      <img src="/alert-prevyn-transparent.png"
        alt="Une main dans des reflets rouges. Repérez le signal. Comprenez l’alerte. Analyse des alertes · Prevyn."
        loading="lazy" width="1672" height="941" />
    </figure>
    <div className="alert-reveal">
      <p className="landing-kicker">Supervision</p>
      <h2 id="alert-reveal-title">Que s’est-il réellement passé&nbsp;?</h2>
      <p>Comparez le risque prédit au résultat Airflow et consultez le diagnostic et les décisions de reprise.</p>
      <a className="landing-action" href="#supervision">Explorer les résultats <span aria-hidden="true">→</span></a>
    </div>
  </section>
}
