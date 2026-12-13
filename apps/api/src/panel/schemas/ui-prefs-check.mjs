/** Self-check: schema prefs rejeita chave/tipo estranho. */
import { parseUiPrefsInput } from './ui-prefs.ts'

const ok = parseUiPrefsInput({ darkMode: true, wallpaper: 'verde' })
if (!ok.ok || ok.prefs.wallpaper !== 'verde' || ok.prefs.darkMode !== true) {
  throw new Error('defaults/merge falhou')
}

const stripped = parseUiPrefsInput({ darkMode: true, evil: 1 })
if (!stripped.ok || 'evil' in stripped.prefs) throw new Error('deveria stripar chave desconhecida')

const badType = parseUiPrefsInput({ darkMode: 'sim' })
if (badType.ok) throw new Error('deveria rejeitar tipo inválido')

console.log('ui-prefs schema ok')
