// Русские словоформы по правилам, без словарей и нейросетей.
//
// Индекс Orca ищет слово целиком: «салфетки» и «салфетка» для него разные слова, «ё» и «е» — тоже.
// Поэтому из слова выделяется основа и к ней приставляются все окончания её типа. Главное правило:
// набор форм зависит только от основы, а не от того, в какой форме слово набрали, — тогда «салфетка»
// и «салфетки» дают одинаковую выдачу. Лишние, несуществующие формы безвредны: индекс их не находит.
// Глаголы не изменяются, латиница и цифры ищутся как есть.

/** Сколько форм одного слова самое большее (без вариантов с «ё»). */
export const MAX_FORMS = 12

const VOWEL = /[аеиоуыэюя]/
const CYRILLIC = /^[а-яё]+$/

/** Служебные слова: в запросе из нескольких слов не ищутся. */
const STOP = new Set(
  ('и в во на с со к ко о об у а но не ни по про из за от до для или что как это при над под без же ли бы то ' +
    'где мы вы он она они я ты его ее их был была было были есть').split(' ')
)

/** Слова, у которых конец похож на окончание, но это часть основы: «диплом», «режим», «музей». */
const WHOLE = new Set(
  ('альбом диплом прием объем заем режим нажим зажим прижим экстрим пилигрим остров покров размах замах ' +
    'клев телеграм инстаграм программ музей юбилей хоккей трофей лицей злодей водолей случай урожай трамвай обычай').split(' ')
)

/** «-ок» и «-ек», где гласная не выпадает: «поток — потока», а не «потка». */
const KEEP_VOWEL = new Set('поток исток восток урок порок пророк игрок знаток электроток оброк человек имярек'.split(' '))

/** Слова, которые чаще пишут через «е», хотя в них «ё»: основа через «е» → основа через «ё». */
const YO = new Map(
  ('счет:счёт расчет:расчёт пересчет:пересчёт подсчет:подсчёт отчет:отчёт учет:учёт зачет:зачёт ' +
    'самолет:самолёт вертолет:вертолёт полет:полёт перелет:перелёт прием:приём объем:объём подъем:подъём съем:съём ' +
    'заем:заём платеж:платёж чертеж:чертёж грабеж:грабёж партнер:партнёр режиссер:режиссёр актер:актёр шофер:шофёр ' +
    'тренажер:тренажёр монтажер:монтажёр визажер:визажёр боксер:боксёр съемк:съёмк пленк:плёнк щетк:щётк ' +
    'решетк:решётк звезд:звёзд берез:берёз елк:ёлк зелен:зелён черн:чёрн желт:жёлт тепл:тёпл темн:тёмн ' +
    'легк:лёгк мертв:мёртв тяжел:тяжёл дешев:дешёв весел:весёл надежн:надёжн учетн:учётн ' +
    'расчетн:расчётн отчетн:отчётн счетчик:счётчик четк:чётк')
    .split(' ')
    .map((pair) => pair.split(':') as [string, string])
)
/** Неизменяемые слова с «ё». */
const YO_WORDS = new Map([['еще', 'ещё']])
/** Несклоняемые слова. */
const FIXED = new Set('фото видео аудио кафе авто промо инфо демо лого меню резюме портфолио метро пальто'.split(' '))

/** Формы, из которых основу по правилам не вывести. */
const IRREGULAR = new Map<string, Base>([
  ['статей', { stem: 'стать', kind: 'vowel' }],
  ['семей', { stem: 'семь', kind: 'vowel' }]
])

type Kind = 'velar' | 'hushing' | 'ts' | 'hard' | 'soft' | 'vowel' | 'adjHard' | 'adjVelar' | 'adjHushing' | 'adjSoft'

// Частые окончания впереди: в запросе из нескольких слов форм на слово берётся меньше.
const ENDINGS: Record<Kind, string> = {
  velar: ' а и у е ой ов ом ам ами ах о',
  hushing: ' а и у е ей ом ем ам ами ах ов',
  ts: ' а ы у е ов ом ей ем ев ам ами ах',
  hard: ' а ы у е ой ов ом ам ами ах о',
  soft: 'ь я и ю е ей ем ью ям ями ях',
  vowel: 'я и е й ю ей ем ев ям ями ях',
  adjHard: 'ый ая ое ые ого ой ых ую ым ом ому ыми',
  adjVelar: 'ий ая ое ие ого ой их ую им ом ому ими',
  adjHushing: 'ий ая ее ие его ей их ую им ем ему ими',
  adjSoft: 'ий яя ее ие его ей их юю им ем ему ими'
}

/** Беглая гласная: «салфетк» → «салфеток», «ручк» → «ручек», «наклейк» → «наклеек», «продавц» → «продавец». */
function withVowel(stem: string): string | null {
  const tail = /^(.*)([^аеиоуыэюя])([кц])$/.exec(stem)
  if (!tail) return null
  const [, head, before, last] = tail
  if (last === 'ц') return before === 'й' || before === 'ь' ? `${head}ец` : `${head}${before}ец`
  if (before === 'й' || before === 'ь') return `${head}ек`
  return `${head}${before}${/[жчшщ]/.test(before) ? 'е' : 'о'}к`
}

/** Обратно: «салфеток» → «салфетк», «наклеек» → «наклейк»; null — гласная своя, не беглая. */
function withoutVowel(word: string): string | null {
  if (KEEP_VOWEL.has(word)) return null
  const tail = /^(.*)([ое])([кц])$/.exec(word)
  if (!tail) return null
  const [, head, vowel, last] = tail
  if (!VOWEL.test(head)) return null
  if (last === 'ц') return vowel === 'е' && !VOWEL.test(head.slice(-1)) ? `${head}ц` : null
  if (vowel === 'е') {
    if (VOWEL.test(head.slice(-1))) return `${head}йк`
    if (/л$/.test(head)) return `${head}ьк`
    return /[жчшщ]$/.test(head) ? `${head}к` : null
  }
  return VOWEL.test(head.slice(-1)) ? null : `${head}к`
}

const nounKind = (stem: string): Kind =>
  /[гкх]$/.test(stem) ? 'velar' : /[жшчщ]$/.test(stem) ? 'hushing' : /ц$/.test(stem) ? 'ts' : 'hard'

type Base = { stem: string; kind: Kind }

/** Прилагательное: только по окончаниям, которых у существительных не бывает. */
function adjective(word: string): Base | null {
  // «складской», «логистической» — прилагательные, «сказкой», «подпиской» — существительные: у них
  // перед «ск» гласная.
  const relative = /^(.+(?:[^аеиоуыэюя]|че)ск)(ой|ом)$/.exec(word)
  if (relative) return { stem: relative[1], kind: 'adjVelar' }
  const found = /^(.{2,}?)(ыми|ими|ого|его|ому|ему|ый|ий|ая|яя|ое|ее|ые|ие|ую|юю|ых|их|ым|им)$/.exec(word)
  if (!found) return null
  const [, stem, ending] = found
  if (stem.length < 3 && !/^(ый|ая|ое|ые|ого|ому|ыми|ых|ую)$/.test(ending)) return null
  if (!VOWEL.test(stem) || VOWEL.test(stem.slice(-1))) return null
  if (/[гкх]$/.test(stem)) return { stem, kind: 'adjVelar' }
  if (/[жшчщ]$/.test(stem)) return { stem, kind: 'adjHushing' }
  if (/^[ыоа]|^ую/.test(ending)) return { stem, kind: 'adjHard' }
  // «последний», «зимний» — мягкие; «описание», «описаний», «интеграция» — существительные.
  return /[^аеиоуыэюя]н$/.test(stem) ? { stem, kind: 'adjSoft' } : null
}

const whole = (word: string): Base =>
  /й$/.test(word) ? { stem: word.slice(0, -1), kind: 'vowel' } : { stem: word, kind: nounKind(word) }

/** Слова-исключения: само слово из списка или «случая», «урожая», похожие на прилагательные. */
function exception(word: string): Base | null {
  if (WHOLE.has(word)) return whole(word)
  const base = `${word.slice(0, -1)}й`
  return IRREGULAR.get(word) ?? (/ая$/.test(word) && WHOLE.has(base) ? whole(base) : null)
}

function noun(word: string): Base {
  const found = /^(.+?)(иями|ями|ами|ях|ах|ям|ам|ов|ев|ой|ей|ом|ем|ью|[аяоеиыуюьй])$/.exec(word)
  if (found) {
    let [, stem, ending] = found
    if (ending === 'иями') {
      stem += 'и'
      ending = 'ями'
    }
    const last = stem.slice(-1)
    if (stem.length >= 2 && VOWEL.test(stem)) {
      if (VOWEL.test(last)) return { stem, kind: 'vowel' }
      // «статья», «семьи»: «ь» перед окончанием — часть основы.
      if (last === 'ь') return { stem, kind: 'vowel' }
      const kind = nounKind(stem)
      if (kind !== 'hard') return { stem, kind }
      if (/^(ь|я|ю|и|ью|ей|ем|ям|ями|ях)$/.test(ending)) return { stem, kind: 'soft' }
      return { stem, kind }
    }
  }
  const dropped = withoutVowel(word)
  if (dropped) return { stem: dropped, kind: nounKind(dropped) }
  return whole(word)
}

/** Формы одного слова: сначала само слово, затем формы основы в постоянном порядке. */
export function wordForms(input: string, limit = MAX_FORMS): string[] {
  const typed = input.toLowerCase()
  const plain = typed.replace(/ё/g, 'е')
  if (!CYRILLIC.test(typed) || plain.length < 3 || isVerb(plain) || FIXED.has(plain) || YO_WORDS.has(plain)) {
    const pair = YO_WORDS.get(plain)
    return [...new Set(pair ? [typed, plain, pair] : [typed, plain])].slice(0, Math.max(1, limit))
  }
  const { stem, kind } = exception(plain) ?? adjective(plain) ?? noun(plain)
  // «статья» → «статей».
  const bare = kind === 'vowel' && stem.endsWith('ь') ? `${stem.slice(0, -1)}ей` : withVowel(stem)
  // Основа в конце слова: «салфетк» без гласной не бывает, вместо неё «салфеток».
  const forms = ENDINGS[kind].split(' ').map((ending) => ((ending === '' || ending === 'й') && bare ? bare : stem + ending))
  const yoStem = YO.get(stem) ?? yoOf(typed, stem)
  const yoBare = yoStem && withVowel(yoStem)
  const all = [typed]
  for (const form of forms) {
    all.push(form)
    if (form === bare) {
      if (yoBare) all.push(yoBare)
    } else if (yoStem) all.push(yoStem + form.slice(stem.length))
  }
  return [...new Set(all)].slice(0, Math.max(1, limit))
}

/** Основа с «ё» из набранного слова, если «ё» попала в основу. */
function yoOf(typed: string, stem: string): string | null {
  const own = typed.slice(0, stem.length)
  return own.includes('ё') && own.replace(/ё/g, 'е') === stem ? own : null
}

/** Неопределённая форма глагола: по правилам существительных её не склонить. */
function isVerb(word: string): boolean {
  if (/(ться|тись|чься)$/.test(word)) return true
  return word.length > 5 && /(ить|ыть|уть|ять|еть|овать|ывать|ивать|авать)$/.test(word) && !/(память|рукоять)$/.test(word)
}

const WORD = /[\p{L}\p{N}]+(?:[-_.@/+#][\p{L}\p{N}]+)*/gu

/** Слова запроса, по которым ищем: без служебных и без повторов, не больше восьми. */
export function queryWords(query: string): string[] {
  const all = [...new Set(query.toLowerCase().match(WORD) ?? [])]
  const main = all.filter((word) => !STOP.has(word))
  return (main.length > 0 ? main : all).slice(0, 8)
}
