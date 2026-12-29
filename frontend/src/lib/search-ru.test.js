// The search in Russian, by a part of the words, with the nearest instead of nothing, and the
// user's own exercises first among equal matches (MCP P1.4).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CATALOGUE, EXIDX, matchExercise, matchGaps, registerSearchNames, searchExercises, similarExercises } from './exercises.js'
import { registerExerciseAliases } from './exercise-aliases.js'
import { _setLangState } from './i18n-core.js'
import { stemRu } from './search-words-ru.js'
import { yoursRank } from './favourites.js'
import names from '../exercise-names/ru.js'
import ru from '../locales/ru.js'

const ids = (q, n = 5, yours) => searchExercises(CATALOGUE, q, yours).slice(0, n).map(e => e.id)
const close = (q, n = 5) => similarExercises(CATALOGUE, q, searchExercises(CATALOGUE, q)).slice(0, n).map(e => e.id)
const russian = () => _setLangState('ru', ru, null, names)
afterEach(() => { _setLangState('en', {}, null, null); registerSearchNames(null); registerExerciseAliases({}) })

it('one word in every case and number is one stem', () => {
  for (const [stem, words] of Object.entries({
    приседан: ['приседание', 'приседания', 'приседании', 'приседаниями'], гантел: ['гантели', 'гантелями', 'гантелеи', 'гантель'],
    тяг: ['тяга', 'тягу', 'тягои', 'тяг'], верхн: ['верхнии', 'верхнего'], выпад: ['выпад', 'выпады', 'выпадов'],
  })) for (const w of words) expect(stemRu(w), w).toBe(stem)
  expect(stemRu('жим')).toBe('жим')
  expect(stemRu('press')).toBe('')
})

// The names in Russian: the app in Russian, and the MCP server, which registers them and stays English.
for (const [where, on] of [['the app in Russian', russian], ['English with the Russian names registered', () => registerSearchNames(names)]]) {
  describe(where, () => {
    beforeEach(on)
    it('finds the everyday lifts by what they are called in a gym', () => {
      for (const [q, id, n = 1] of [
        ['жим лежа', '0025'], ['жим лёжа', '0025'], ['ЖИМ ЛЁЖА', '0025'], ['приседания со штангой', '3593'], ['присед', '0043'], ['становая', '0032'],
        ['румынка', '0085'], ['жим ногами', '0739'], ['турник', '0652'], ['подтягивания', '0652'], ['отжимания', '0662'], ['планка', '0463'],
        ['скручивания', '0274'], ['разводка гантелей', '0308'], ['тяга блока к поясу', '0861', 3], ['гакк', '0743', 3], ['брусья', '0251'],
        ['кошка-корова', '4580', 2], ['молотки', '0313', 3], ['бабочка', '0596', 3], ['хват снизу верхний блок', '0245', 3],
      ]) expect(ids(q, n), q).toContain(id)
    })
    it('forgives typos', () => {
      expect(ids('преседания', 20)).toContain('1197')
      expect(ids('жим гантеляи лежа')).toContain('0289')
      expect(ids('падтягивание')).toContain('0652')
    })
    it('finds by a part of the words', () => {
      expect(ids('подтяг')).toContain('0652')
      expect(ids('гиперэкст')).toContain('0489')
    })
    it('a muscle opens on what trains it', () => {
      expect(ids('бицепс')).toContain('0031')
      expect(ids('бицепс', 5)).not.toContain('0599')   // the leg curl trains the "бицепс бедра"
      expect(ids('спина', 8)).toContain('0652')
      expect(ids('грудь', 8)).toContain('0025')
    })
  })
}

it('an app in English still understands the Russian words for equipment and movements', () => {
  expect(ids('жим лежа')).toContain('0025')
  expect(ids('приседания со штангой')).toContain('0043')
  expect(ids('гантели на бицепс')).toContain('0294')
})

it('reverse grip and underhand are one thing: the search that found nothing finds both pulldowns', () => {
  for (const on of [() => {}, russian, () => registerSearchNames(names)]) {
    on()
    expect(ids('reverse grip lat pulldown underhand')).toEqual(expect.arrayContaining(['5123', '0245']))
  }
})

it('answers with the nearest and says what they lack, and with nothing when nothing is near', () => {
  registerSearchNames(names)
  const q = 'жим гантелей зюзюка'
  expect(ids(q)).toEqual([])
  expect(close(q).length).toBeGreaterThan(0)
  expect(matchGaps(EXIDX['0289'], q)).toEqual({ missing: ['зюзюка'], typos: [] })
  expect(matchGaps(EXIDX['0289'], 'dumbel zzzz press')).toEqual({ missing: ['zzzz'], typos: [] })
  expect(matchGaps(EXIDX['0289'], 'dumbbellll press').typos).toEqual([{ typed: 'dumbbellll', name: 'dumbbell' }])
  // Fewer than half of the words are known: still better than nothing.
  expect(close('покажи пожалуйста что нибудь пуловер', 30)).toContain('0073')
  for (const nonsense of ['xqzvw', 'йцукенгш', 'asdfghjkl', 'ыыыыыы', '12345678', '???', 'зщшгне фывапр']) {
    expect(ids(nonsense), nonsense).toEqual([])
    expect(close(nonsense), nonsense).toEqual([])
  }
})

it('the user\'s own name for an exercise counts as its name', () => {
  russian()
  registerExerciseAliases({ 2664: ['тяга с блинами на обе стороны'] }, { 2664: 'тяга с блинами на обе стороны' })
  expect(ids('тяга с блинами на обе стороны', 1)).toEqual(['2664'])
  expect(ids('блины обе стороны', 1)).toEqual(['2664'])
  expect(matchExercise(EXIDX['2664'], 'обе стороны')).toBe(true)
})

describe('the user\'s own first', () => {
  const S = {
    favEx: ['0047'], routines: [], // incline bench press
    workouts: [{ d: '2026-03-01', entries: [{ id: '0122', sets: [{ done: true }] }, { id: '0748', sets: [{ done: true }] }] }],
  }
  it('among equal matches: done, then a favourite, then the rest in the search\'s order', () => {
    const plain = ids('bench press', 200), mine = ids('bench press', 200, yoursRank(S))
    expect(plain[0]).toBe('0025')
    expect(mine.slice(0, 4)).toEqual([...['0122', '0748'].sort((a, b) => plain.indexOf(a) - plain.indexOf(b)), '0047', '0025'])
    expect(mine.slice(3)).toEqual(plain.filter(id => !['0122', '0748', '0047'].includes(id)))
  })
  it('never puts a weak match above an exact one', () => {
    // Done, and "chest" is only the muscle it trains, not its name.
    const done = yoursRank({ workouts: [{ d: '2026-03-01', entries: [{ id: '0025', sets: [{ done: true }] }] }] })
    const got = ids('chest press', 300, done)
    expect(got).toContain('0025')
    expect(got.indexOf('0025')).toBeGreaterThan(got.indexOf('0576'))
    // The name exactly as typed stays first.
    const burpees = yoursRank({ workouts: [{ d: '2026-03-01', entries: [{ id: ids('dumbbell burpee', 1)[0], sets: [{ done: true }] }] }] })
    expect(ids('burpee', 1, burpees)).toEqual(ids('burpee', 1))
  })
  it('leaves the order alone when nothing found is theirs', () => {
    expect(ids('squat', 400, yoursRank(S))).toEqual(ids('squat', 400))
  })
})
