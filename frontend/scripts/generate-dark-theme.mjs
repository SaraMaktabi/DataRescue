// Génère src/theme-dark.css à partir des feuilles du tableau de bord.
// Chaque couleur hexadécimale garde sa teinte ; sa luminosité est inversée pour le mode sombre.
// Relancer après une modification des couleurs : node scripts/generate-dark-theme.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')
const sheets = ['style.css', 'workbench.css', 'overview.css', 'filters.css', 'incident-inbox.css', 'incident-dossiers.css', 'closing-studio.css']
const prefix = ':root[data-theme="dark"]'
// Éléments déjà sombres dans le thème clair : on les garde tels quels.
const keepSelector = /dashboard-sidebar|sidebar-|dossier-hero|dossier-action|bank-card|bank-score|bank-decision|bank-chip|bank-contactless|bank-wordmark|skip-link|^:root|^\*|^body|^html/
const skipProperty = /^(box-shadow|text-shadow|mask-image|-webkit-mask)/
// Variables de couleur déjà sombres (fond du bandeau de dossier).
const keepProperty = /^--(plum|glow-[a-z-]+|chart-[a-z-]+)$/

function toHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min, s = l > .5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h / 6, s, l]
}
function fromHsl(h, s, l) {
  if (!s) return [l, l, l].map(v => Math.round(v * 255))
  const q = l < .5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q
  const channel = t => {
    t = (t + 1) % 1
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p
  }
  return [channel(h + 1 / 3), channel(h), channel(h - 1 / 3)].map(v => Math.round(v * 255))
}
function lightness(hex) {
  let value = hex.slice(1)
  if (value.length <= 4) value = [...value].map(c => c + c).join('')
  return toHsl(...[0, 2, 4].map(i => parseInt(value.slice(i, i + 2), 16)))[2]
}
function invert(hex) {
  let value = hex.slice(1)
  if (value.length <= 4) value = [...value].map(c => c + c).join('')
  const [r, g, b] = [0, 2, 4].map(i => parseInt(value.slice(i, i + 2), 16))
  const alpha = value.length === 8 ? value.slice(6) : ''
  const [h, s, l] = toHsl(r, g, b)
  // Blanc → fond très sombre, encre sombre → texte clair, couleurs moyennes à peine éclaircies.
  // Les surfaces presque blanches gardent leur ordre : une carte blanche reste plus claire que le fond.
  const nl = l > .9 ? .075 + (l - .9) * .55
    : Math.min(.95, Math.max(.07, .07 + (1 - l) * .88 + (s > .45 && l > .3 && l < .7 ? .08 : 0)))
  const ns = l > .9 ? s * .55 : s
  return '#' + fromHsl(h, ns, nl).map(v => v.toString(16).padStart(2, '0')).join('') + alpha
}

function splitSelectors(selector) {
  const parts = []; let depth = 0, current = ''
  for (const char of selector) {
    if (char === '(') depth++
    if (char === ')') depth--
    if (char === ',' && !depth) { parts.push(current.trim()); current = '' } else current += char
  }
  return [...parts, current.trim()].filter(Boolean)
}

function convertRule(selector, body) {
  const selectors = splitSelectors(selector)
  if (selectors.some(item => keepSelector.test(item))) return ''
  const isAppRoot = selectors.length === 1 && selectors[0] === '.app'
  const declarations = body.split(';').map(item => item.trim()).filter(Boolean).flatMap(declaration => {
    const index = declaration.indexOf(':')
    const property = declaration.slice(0, index).trim(), value = declaration.slice(index + 1).trim()
    if (!/#[0-9a-fA-F]{3,8}\b/.test(value) || skipProperty.test(property) || keepProperty.test(property)) return []
    if (isAppRoot && !property.startsWith('--')) return []
    const colors = value.match(/#[0-9a-fA-F]{3,8}\b/g)
    // Un texte déjà clair est posé sur un fond sombre ou coloré : il reste tel quel.
    if (property === 'color' && colors.every(color => lightness(color) > .75)) return []
    // Un fond déjà sombre est un encart volontaire (bandeau, carte) : il reste tel quel.
    if (/^background/.test(property) && colors.every(color => lightness(color) < .3)) return []
    return [`${property}: ${value.replace(/#[0-9a-fA-F]{3,8}\b/g, invert)}`]
  })
  if (!declarations.length) return ''
  return `${selectors.map(item => `${prefix} ${item}`).join(',\n')} { ${declarations.join('; ')}; }\n`
}

function convert(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '')
  let out = '', i = 0
  while (i < css.length) {
    const open = css.indexOf('{', i)
    if (open < 0) break
    const head = css.slice(i, open).trim()
    let depth = 1, j = open + 1
    while (depth && j < css.length) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; j++ }
    const body = css.slice(open + 1, j - 1)
    if (head.startsWith('@media') || head.startsWith('@supports')) {
      const inner = convert(body)
      if (inner) out += `${head} {\n${inner}}\n`
    } else if (!head.startsWith('@')) out += convertRule(head, body)
    i = j
  }
  return out
}

let output = '/* Fichier généré par scripts/generate-dark-theme.mjs : ne pas modifier à la main. */\n'
output += `${prefix} .app { color-scheme: dark; }\n`
for (const sheet of sheets) output += `\n/* ${sheet} */\n` + convert(readFileSync(join(src, sheet), 'utf8'))
// Réglages manuels : boutons pleins (texte blanc) gardés sur un rouge soutenu.
output += `
/* Réglages manuels */
${prefix} .button-primary { background: #d4203f; color: #fff; }
${prefix} .button-primary:enabled:hover { background: #e83a57; }
`
writeFileSync(join(src, 'theme-dark.css'), output)
console.log(`theme-dark.css : ${output.split('\n').length} lignes`)
