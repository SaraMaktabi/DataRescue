import type { CSSProperties } from 'react'
import logoUrl from './assets/reflow-logo.png'
import markUrl from './assets/reflow-mark.png'

export const brandName = 'ReFlow'

// Les images sont des masques : le logo prend la couleur du texte (noir en clair, blanc en sombre).
const logoRatio = 1218 / 231
const markRatio = 442 / 231

function maskStyle(src: string, height: number, ratio: number) {
  return { '--brand-src': `url(${src})`, height, width: Math.round(height * ratio) } as CSSProperties
}

/** Symbole ReFlow seul (le R et ses pixels). */
export function BrandMark({ size = 28 }: { size?: number }) {
  return <span className="brand-mask brand-mark" style={maskStyle(markUrl, size, markRatio)} aria-hidden="true" />
}

/** Logo complet ReFlow. */
export default function Brand({ size = 30 }: { size?: number }) {
  return <span className="brand-mask brand-logo" style={maskStyle(logoUrl, size, logoRatio)} aria-hidden="true" />
}
