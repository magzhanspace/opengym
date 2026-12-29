import { describe, expect, it } from 'vitest'
import { favIds, isFav, toggleFav, sortFavouritesFirst, lastDoneOf, yoursRank } from './favourites.js'

const ex = id => ({ id, n: id })

describe('favourites', () => {
  it('reads a profile without the field as no favourites', () => {
    expect(favIds({})).toEqual([])
    expect(favIds({ favEx: null })).toEqual([])
    expect(isFav({}, '0001')).toBe(false)
  })

  it('toggles an id in and out of the list and reports the new state', () => {
    const s = {}
    expect(toggleFav(s, '0001')).toBe(true)
    expect(toggleFav(s, 'c123')).toBe(true)
    expect(s.favEx).toEqual(['0001', 'c123'])
    expect(isFav(s, '0001')).toBe(true)
    expect(toggleFav(s, '0001')).toBe(false)
    expect(s.favEx).toEqual(['c123'])
  })

  it('moves favourites to the front and keeps both halves in their original order', () => {
    const list = ['a', 'b', 'c', 'd', 'e'].map(ex)
    const S = { favEx: ['d', 'b', 'zzz-not-listed'] }
    expect(sortFavouritesFirst(list, S).map(e => e.id)).toEqual(['b', 'd', 'a', 'c', 'e'])
  })

  it('returns the very same list when there are no favourites', () => {
    const list = ['a', 'b'].map(ex)
    expect(sortFavouritesFirst(list, {})).toBe(list)
  })
})

describe('whose an exercise is, for a search', () => {
  const S = {
    favEx: ['b', 'a'], routines: [{ ex: [{ id: 'c' }, { id: 'a' }] }],
    workouts: [
      { d: '2026-02-01', entries: [{ id: 'a', sets: [{ done: true }] }, { id: 'd', sets: [{ done: false }] }] },
      { d: '2026-01-01', entries: [{ id: 'a', sets: [{ done: true }] }, { id: 'e', sets: [{ sides: { L: { done: true }, R: { done: false } } }] }] },
    ],
  }
  it('last done is the newest day with a finished set, one side of a set counting', () => {
    expect(lastDoneOf(S)).toEqual({ a: '2026-02-01', e: '2026-01-01' })
    expect(lastDoneOf({})).toEqual({})
  })
  it('done before a favourite before planned; a set never ticked is nothing', () => {
    expect(['a', 'b', 'c', 'd', 'e', 'f'].map(id => yoursRank(S)(ex(id)))).toEqual([1, 2, 3, 0, 1, 0])
  })
})
