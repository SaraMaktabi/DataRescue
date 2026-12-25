export const brandName = 'ReFlow'

/** Nom ReFlow en texte simple : il prend la couleur du texte autour de lui. */
export default function Brand({ size = 30 }: { size?: number }) {
  return <span className="brand-logo" style={{ fontSize: size }} aria-hidden="true">{brandName}</span>
}
