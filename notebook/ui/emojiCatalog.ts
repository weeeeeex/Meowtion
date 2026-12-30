/*! @emoji-mart/data 1.2.1 — MIT License
 * Copyright (c) Missive.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { offered } from './pageIcons'
import { pageIconKey } from './PageGlyph'

type EmojiData = {
  categories: { id: string; emojis: string[] }[]
  emojis: Record<string, { name: string; keywords: string[]; skins: { native: string }[] }>
  aliases: Record<string, string>
}

// Reuse BlockNote's lazy native emoji chunk in both hoisted and offline pnpm layouts.
const sources = import.meta.glob<EmojiData>([
  '../node_modules/@emoji-mart/data/sets/15/native.json',
  '../node_modules/.pnpm/node_modules/@emoji-mart/data/sets/15/native.json',
], { exhaustive: true, import: 'default' })

const words: Record<string, string> = {
  us: 'usa america сша америка штаты', ru: 'рф россия', gb: 'британия англия',
  heart: 'love сердце любовь', broken_heart: 'разбитое сердце', fire: 'огонь пламя',
  grinning: 'смайл улыбка смайлик', joy: 'lol смех слезы радость', smile: 'улыбка радость',
  cry: 'плач слеза', sob: 'слезы грусть', '+1': 'лайк палец вверх', '-1': 'дизлайк палец вниз',
  star: 'звезда', sparkles: 'блеск искры', rocket: 'ракета космос', sunny: 'солнце',
  crescent_moon: 'луна месяц', earth_africa: 'земля мир глобус', rainbow: 'радуга',
  cat: 'кот котик котенок', cat2: 'кошка кот', dog: 'собака пес щенок', fox_face: 'лиса',
  coffee: 'кофе чай', pizza: 'пицца', apple: 'яблоко', cake: 'торт', birthday: 'день рождения',
  books: 'книги учеба библиотека', book: 'книга чтение', memo: 'заметка заметки писать',
  notebook: 'блокнот тетрадь', mortar_board: 'учеба университет', file_folder: 'папка',
  computer: 'компьютер ноутбук', bulb: 'лампочка идея', brain: 'мозг', key: 'ключ',
  white_check_mark: 'галочка готово', pushpin: 'кнопка булавка', dart: 'цель мишень',
  house: 'дом', airplane: 'самолет', car: 'машина автомобиль', musical_note: 'музыка нота',
}

function normalize(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/\./g, '').replace(/[:_]+|-(?!1\b)/g, ' ').replace(/\s+/g, ' ').trim()
}

// Accept a single glyph, including pasted skin tones, ZWJ sequences, flags and keycaps.
export function isEmoji(text: unknown): text is string {
  return typeof text === 'string' && text.length <= 48 && offered(pageIconKey(text)) &&
    /^(?:\p{Regional_Indicator}{2}|[0-9#*]\ufe0f?\u20e3|\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]*(?:\u200d\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]*)*(?:[\u{e0020}-\u{e007e}]+\u{e007f})?)$/u.test(text)
}

export type EmojiGroup = { id: string; icons: string[] }
export type Catalog = ReturnType<typeof index>

function index(data: EmojiData) {
  const countries = new Intl.DisplayNames(['ru'], { type: 'region' })
  const aliases = new Map<string, string[]>()
  for (const [alias, id] of Object.entries(data.aliases)) {
    aliases.set(id, [...(aliases.get(id) ?? []), alias])
  }
  const names = new Map<string, string>()
  const entries: { icon: string; exact: string[]; name: string; terms: string }[] = []
  const groups = data.categories.map(category => ({
    id: category.id,
    icons: category.emojis.map(id => {
      const { name, skins, keywords } = data.emojis[id]
      const icon = skins[0].native
      names.set(pageIconKey(icon), name)
      const exact = [id, name, ...(aliases.get(id) ?? [])].map(normalize)
      if (category.id === 'flags') {
        const code = id.replace(/^flag-/, '')
        if (/^[a-z]{2}$/.test(code)) {
          const country = countries.of(code.toUpperCase()) ?? ''
          exact.push(code, normalize(country), normalize(name.replace(/ Flag$/, '')))
        }
      }
      const terms = normalize([...exact, ...keywords, words[id], category.id,
        category.id === 'flags' ? 'флаг флаги' : ''].join(' '))
      if (offered(pageIconKey(icon))) entries.push({ icon, exact, name: normalize(name), terms: ` ${terms}` })
      return icon
    }).filter(icon=>offered(pageIconKey(icon))),
  }))
  const icons = entries.map(entry => entry.icon)
  function search(text: string) {
    if (isEmoji(text)) return [text]
    const query = normalize(text)
    if (!query) return []
    // A shortcode or country code beats a partial keyword match (e.g. "us" or ":cat:").
    const tokens = query.split(' ').map(token => ` ${token}`)
    const matches: string[][] = [[], [], [], []]
    for (const { icon, exact, name, terms } of entries) {
      if (exact.includes(query)) matches[0].push(icon)
      else if (name.startsWith(query)) matches[1].push(icon)
      else if (terms.includes(` ${query} `) || terms.endsWith(` ${query}`)) matches[2].push(icon)
      else if (tokens.every(token => terms.includes(token))) matches[3].push(icon)
    }
    return matches.flat()
  }
  return { groups, icons, names, search }
}

let cached: Catalog | undefined
export async function loadCatalog() {
  if (!cached) cached = index(await Object.values(sources)[0]())
  return cached
}
