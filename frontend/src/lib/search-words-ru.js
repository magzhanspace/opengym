// Russian for the exercise search (exercises.js): the stem of a word, so "приседания", "приседаний"
// and "приседание" are one word, and what gyms call things where the catalogue says it another way.
// Everything here is in the search's own spelling (normalizeStr): lower case, ё as е and й as и.

const ENDINGS = ['иями', 'ями', 'ами', 'ыми', 'ими', 'ого', 'его', 'ому', 'ему', 'иях', 'ием',
  'ах', 'ях', 'ов', 'ев', 'еи', 'ои', 'ыи', 'ии', 'ая', 'яя', 'ое', 'ее', 'ые', 'ие', 'ую', 'юю', 'ия', 'ию',
  'ом', 'ем', 'ам', 'ям', 'ым', 'им', 'их', 'ых', 'ью', 'а', 'я', 'о', 'е', 'ы', 'и', 'у', 'ю', 'ь']
const CYRILLIC = /^[а-я]+$/

const stems = new Map()
/** The word without its case endings, three letters at least; '' for a word that is not Russian. */
export function stemRu(word) {
  let s = stems.get(word)
  if (s !== undefined) return s
  s = CYRILLIC.test(word) ? word : ''
  for (let cut = !!s; cut;) {
    const end = ENDINGS.find(x => s.length - x.length >= 3 && s.endsWith(x))
    if (end) s = s.slice(0, -end.length)
    else cut = false
  }
  if (stems.size > 20000) stems.clear()
  stems.set(word, s)
  return s
}

// Words that say nothing about the exercise: "приседания со штангой" is a squat and a barbell.
export const FILLER = new Set(['с', 'со', 'на', 'в', 'во', 'к', 'ко', 'из', 'у', 'о', 'об', 'по', 'для', 'от', 'и', 'или',
  'with', 'the', 'a', 'an', 'of', 'for', 'and', 'using'])

// One thing said in several words. Each is read as one word of the query, SYNONYMS or SLANG below
// (and in exercises.js) say what the catalogue calls it.
export const PHRASES = [
  [/(^|\s)(reverse|underhand|supinated)[\s-]+grip(?=\s|$)/g, 'underhand'],
  [/(^|\s)(pronated|overhand)[\s-]+grip(?=\s|$)/g, 'overhand'],
  [/(^|\s)(обратн[а-я]+|супинированн[а-я]+|нижн[а-я]+)\s+хват[а-я]*(?=\s|$)/g, 'underhand'],
  [/(^|\s)хват[а-я]*\s+снизу(?=\s|$)/g, 'underhand'],
  [/(^|\s)(прям[а-я]+|пронированн[а-я]+|верхн[а-я]+)\s+хват[а-я]*(?=\s|$)/g, 'overhand'],
  [/(^|\s)хват[а-я]*\s+сверху(?=\s|$)/g, 'overhand'],
  [/(^|\s)(вертикальн[а-я]+\s+тяг[а-я]*|тяг[а-я]*\s+(верхнего\s+блока|сверху))(?=\s|$)/g, 'pulldown'],
  [/(^|\s)(горизонтальн[а-я]+\s+тяг[а-я]*|тяг[а-я]*\s+(нижнего\s+блока|(нижнего\s+)?блока\s+к\s+(поясу|животу)))(?=\s|$)/g, 'seatedrow'],
  [/(^|\s)(мертв[а-я]+\s+тяг[а-я]*)(?=\s|$)/g, 'мертвая'],
  [/(^|\s)(свои|своим|собственныи|собственным)\s+вес(ом)?(?=\s|$)/g, 'bodyweight'],
  [/(^|\s)(крив[а-я]+|изогнут[а-я]+)\s+гриф[а-я]*(?=\s|$)/g, 'ez'],
]

// Gym words by their stem: always read as these too, whatever the exercise's Russian name says.
const SLANG = {
  гантел: ['dumbbell'], штанг: ['barbell'], гир: ['kettlebell'], резинк: ['band'], эспандер: ['band'], блочн: ['cable'],
  кроссовер: ['crossover', 'cross over'], тренажер: ['lever', 'machine', 'sled'], рычажн: ['lever'],
  хаммер: ['plate loaded', 'hammer'], хамер: ['plate loaded', 'hammer'], блин: ['plate loaded', 'weighted plate'], диск: ['plate loaded', 'weighted plate'],
  турник: ['pull up', 'chin up'], перекладин: ['pull up', 'chin up'], гравитрон: ['assisted pull up', 'assisted chin up', 'assisted chest dip', 'assisted triceps dip'],
  разводк: ['fly', 'lateral raise'], бабочк: ['pec deck', 'seated fly'], молотк: ['hammer'], румынк: ['romanian deadlift'],
  мертв: ['straight leg deadlift', 'stiff leg deadlift', 'stiff legged deadlift', 'romanian deadlift'],
  пояс: ['seated row', 'low row', 'bent over row'], орбитрек: ['elliptical'], велосипед: ['stationary bike'], велотренажер: ['bike'],
  гребл: ['rowing'], протяжк: ['upright row'], пресс: ['crunch', 'sit up'], качел: ['swing'], берпи: ['burpee'],
}
// A muscle named on its own, by the exact word: "ноги" asks for legs, "жим ногами" does not.
const MUSCLE = {
  спина: ['back', 'lats'], грудь: ['chest'], ноги: ['legs', 'quads'], плечи: ['shoulders', 'delts'], бицепс: ['biceps'], трицепс: ['triceps'],
  пресс: ['abs'], кор: ['abs'], икры: ['calves'], ягодицы: ['glutes'], попа: ['glutes'], предплечья: ['forearms'], шея: ['neck'],
  трапеция: ['traps'], дельты: ['delts'], широчаишие: ['lats'], квадрицепс: ['quads'], кардио: ['cardio'],
}
// The movement in English, for an exercise with no Russian name: one of the user's own typed in
// English, or the whole catalogue while the app is in English.
const MOVES = {
  жим: ['press'], присед: ['squat'], приседан: ['squat'], тяг: ['row', 'pulldown', 'deadlift', 'pull'], становои: ['deadlift'], станов: ['deadlift'],
  сгибан: ['curl'], разгибан: ['extension', 'pushdown'], подтягиван: ['pull up', 'chin up'], отжиман: ['push up', 'dip'], брус: ['dip'],
  выпад: ['lunge'], подъем: ['raise'], мах: ['raise', 'swing'], разведен: ['fly', 'raise'], сведен: ['fly'], скручиван: ['crunch', 'twist'],
  планк: ['plank'], шраг: ['shrug'], пуловер: ['pullover'], гиперэкстенз: ['hyperextension'], мост: ['bridge', 'hip thrust'], мостик: ['bridge', 'hip thrust'],
  леж: ['lying', 'bench'], сид: ['seated'], сто: ['standing'], наклон: ['bent over', 'incline'], наклонн: ['incline'],
  узк: ['close', 'narrow'], широк: ['wide'], хват: ['grip'], груд: ['chest'], ног: ['leg', 'legs'], рук: ['arm'], голов: ['overhead'], спин: ['back'],
  бедр: ['hip', 'thigh'], румынск: ['romanian'], болгарск: ['bulgarian'], французск: ['skull', 'french', 'lying triceps extension'], молотков: ['hammer'],
  фронтальн: ['front'], сум: ['sumo'], обратн: ['reverse'], боков: ['side', 'lateral'], растяжк: ['stretch'], прыж: ['jump'], бег: ['run'], ходьб: ['walk'],
  верхн: ['upper', 'high'], блок: ['cable', 'pulldown'], гакк: ['hack'], смит: ['smith'], лент: ['band'], кошк: ['cat'], коров: ['cow'], скот: ['preacher'], скотт: ['preacher'],
}
// What a phrase above is called when its words stand apart in the name: all of them, in any order.
export const APART = {
  underhand: [['reverse', 'grip'], ['обратным', 'хватом']], overhand: [['pronated'], ['прямым', 'хватом']],
  pulldown: [['верхнего', 'блока']], seatedrow: [['нижнего', 'блока'], ['тяга', 'блоке', 'сидя']],
}
const NONE = []
/** What a Russian query word means in the catalogue's English: { always, moves }. */
export function russianWords(word) {
  const stem = stemRu(word)
  if (!stem) return { stem, always: NONE, moves: NONE }
  return { stem, always: [...(SLANG[stem] || NONE), ...(MUSCLE[word] || NONE)], moves: MOVES[stem] || NONE }
}
