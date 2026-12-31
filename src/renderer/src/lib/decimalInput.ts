/**
 * Normalize free-text decimal inputs: Persian and Arabic-Indic digits, the Arabic decimal
 * separator (U+066B), and a decimal comma ("1,5"). A thousands-style "1,000" is left
 * unchanged so it is rejected instead of silently becoming 1.
 */
export function normalizeDecimalInput(raw: string): string {
  return raw
    .trim()
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\u066B/g, '.')
    .replace(/,(?=\d{0,2}$)/, '.')
}
