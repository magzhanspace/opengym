// @vitest-environment happy-dom
// The day sheet's header names the plan the day would have without its override. In a coach
// week that is the queue's session for the day, in front of the weekday's own routines — the
// same answer the Home row gives — not the weekday list alone. The list itself puts the
// week's remaining sessions first under 'Coach week': picking one pins it to the day (the
// same per-date override), and one already pinned to another day shows that day.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRoot } from 'react-dom/client'
import { useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { dayOverrideSheet } from './sheets.jsx'
import { todayISO, isoOf, fmtDate, exCount } from './lib/format.js'

const routines = [
  { id: 'd1', name: 'US W1 D1', emoji: null, ex: [{ id: '0025' }] },
  { id: 'd2', name: 'US W1 D2', emoji: null, ex: [{ id: '0025' }] },
  { id: 'own', name: 'Core', emoji: null, ex: [{ id: '0025' }] },
]
const SINCE = Date.now() - 2 * 86400000
const daysFromToday = n => { const d = new Date(todayISO() + 'T12:00:00'); d.setDate(d.getDate() + n); return isoOf(d) }
const queue = { ids: ['d1', 'd2'], since: SINCE, startsOn: daysFromToday(-1), label: 'US W1' }
// A finished workout on `id`, started after the apply — the DONE RULE counts it for this week.
const logged = id => {
  const start = SINCE + 3600000
  return { id: 'w-' + id, d: isoOf(new Date(start)), start, end: start + 3600000, routineIds: [id], routineId: id, name: routines.find(r => r.id === id).name, entries: [] }
}
const mounted = []

function renderTop() {
  const sheet = useUI.getState().sheets.at(-1)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push(root)
  act(() => root.render(sheet.render(() => useUI.getState().closeSheet(sheet.id))))
  return host
}
const header = host => host.querySelector('.muted.small').textContent
const heading = host => host.querySelector('h4.sec')?.textContent
const lists = host => [...host.querySelectorAll('.list')].map(l => [...l.querySelectorAll('.item .tt')].map(e => e.textContent))
const rowOf = (host, name) => [...host.querySelectorAll('.item')].find(el => el.querySelector('.tt')?.textContent === name)
// What a tap on the row lands on: the name's button, or a row that is one itself (Rest, Back to weekly plan).
const tapOf = (host, name) => { const row = rowOf(host, name); return row?.querySelector('.tap-main') ?? row }
const btn = (host, label) => [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent) === label)
// The host is rendered before act() starts: a render nested in act() is not flushed yet.
const click = el => act(() => el.click())
const setS = (over = {}) => useStore.setState(s => ({ S: { ...s.S, routines, week: {}, dayPlan: {}, workouts: [], active: null, queue, ...over }, user: null }))

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  useUI.setState({ sheets: [], toastMsg: '' })
  document.body.innerHTML = ''
})
afterEach(() => { act(() => { mounted.splice(0).forEach(r => r.unmount()) }) })

describe('Day sheet header in a coach week', () => {
  it('names the queue session for today, with the weekday\'s own routine after it', () => {
    setS()
    dayOverrideSheet(todayISO())
    expect(header(renderTop())).toMatch(/^Weekly plan: US W1 D1/)
    setS({ week: { [new Date().getDay()]: ['own'] } })
    dayOverrideSheet(todayISO())
    expect(header(renderTop())).toMatch(/^Weekly plan: US W1 D1 \+ Core/)
  })

  it('a rest override for today still shows the plan it replaced, marked as changed', () => {
    setS({ dayPlan: { [todayISO()]: 'rest' } })
    dayOverrideSheet(todayISO())
    const h = header(renderTop())
    expect(h).toMatch(/^Weekly plan: US W1 D1/)
    expect(h).toContain('changed for this day')
  })

  it('another day has no queue session: the weekday alone, or Rest', () => {
    const tomorrow = daysFromToday(1)
    setS({ week: { [new Date(tomorrow + 'T12:00:00').getDay()]: ['own'] } })
    dayOverrideSheet(tomorrow)
    expect(header(renderTop())).toMatch(/^Weekly plan: Core/)
    setS()
    dayOverrideSheet(tomorrow)
    expect(header(renderTop())).toMatch(/^Weekly plan: Rest/)
  })
})

describe('Day sheet list in a coach week', () => {
  it('a fulfilled pin — the session pinned here already done — reads as no change; the clear row stays', () => {
    setS({ dayPlan: { [todayISO()]: 'd1' }, workouts: [logged('d1')] })
    dayOverrideSheet(todayISO())
    const host = renderTop()
    expect(header(host)).toMatch(/^Weekly plan: US W1 D2/)
    expect(header(host)).not.toContain('changed for this day')
    expect(rowOf(host, 'Back to weekly plan')).toBeTruthy()
  })

  it("the pinned day's own sheet shows the exercise count, not its own date again", () => {
    const friday = daysFromToday(2)
    setS({ dayPlan: { [friday]: 'd2' } })
    dayOverrideSheet(friday)
    const host = renderTop()
    expect(rowOf(host, 'US W1 D2').querySelector('.ss').textContent).toBe(exCount(1))
    // …while from today's sheet the same session wears Friday.
    dayOverrideSheet(todayISO())
    expect(rowOf(renderTop(), 'US W1 D2').querySelector('.ss').textContent).toBe(fmtDate(friday, true))
    // A session pinned to today wears today from another day's sheet, though the row lights it as next.
    setS({ dayPlan: { [todayISO()]: 'd2' } })
    dayOverrideSheet(friday)
    expect(rowOf(renderTop(), 'US W1 D2').querySelector('.ss').textContent).toBe(fmtDate(todayISO(), true))
  })

  it('lists the remaining sessions first under Coach week, a done session down in the plain list', () => {
    setS({ workouts: [logged('d1')] })
    dayOverrideSheet(todayISO())
    const host = renderTop()
    expect(heading(host)).toBe('Coach week')
    const [coach, plain] = lists(host)
    expect(coach).toEqual(['US W1 D2'])
    expect(plain).toEqual(['US W1 D1', 'Core', 'Rest / skip this day'])
  })

  it('your own loop is headed Your loop, not Coach week', () => {
    setS({ queue: { ...queue, rotationId: 'r1' }, rotation: { id: 'r1', sequence: ['d1', 'd2'], label: 'Rotation' } })
    try {
    dayOverrideSheet(todayISO())
    expect(heading(renderTop())).toBe('Your loop')
    } finally { useStore.setState(s => ({ S: { ...s.S, rotation: null } })) }
  })

  it('picking a coach row pins that session to the day', () => {
    const friday = daysFromToday(2)
    setS()
    dayOverrideSheet(friday)
    const host = renderTop()
    act(() => tapOf(host, 'US W1 D2').click())
    expect(useStore.getState().S.dayPlan[friday]).toBe('d2')
    expect(useUI.getState().sheets).toHaveLength(0)
    expect(useUI.getState().toastMsg).toBe(`US W1 D2 planned for ${fmtDate(friday)}`)
  })

  it('a session pinned to another day shows that day instead of its exercise count', () => {
    const friday = daysFromToday(2)
    setS({ dayPlan: { [friday]: 'd2' } })
    dayOverrideSheet(todayISO())
    const host = renderTop()
    expect(rowOf(host, 'US W1 D2').querySelector('.ss').textContent).toBe(fmtDate(friday, true))
    expect(rowOf(host, 'US W1 D1').querySelector('.ss').textContent).toBe(exCount(1))
  })

  it('picking a coach row on a day that holds another session trains that one instead', () => {
    const friday = daysFromToday(2)
    setS({ dayPlan: { [friday]: 'd1', [daysFromToday(3)]: 'd2' } })
    dayOverrideSheet(friday)
    click(tapOf(renderTop(), 'US W1 D2'))
    expect(useStore.getState().S.dayPlan).toEqual({ [friday]: 'd2' })
  })

  it('Skip lets a session go with an Undo; a skipped one says so and can come back', () => {
    setS()
    dayOverrideSheet(todayISO())
    click(btn(renderTop(), 'Skip US W1 D1'))
    const S = () => useStore.getState().S
    expect(S().queue.skipped.map(x => x.id)).toEqual(['d1'])
    expect(useUI.getState().toastMsg).toBe('“US W1 D1” skipped.')
    dayOverrideSheet(todayISO())
    const host = renderTop()
    expect(header(host)).toMatch(/^Weekly plan: US W1 D2/)
    expect(lists(host)[0]).toEqual(['US W1 D2', 'US W1 D1'])
    expect(rowOf(host, 'US W1 D1').querySelector('.ss').textContent).toBe('Skipped')
    act(() => useUI.getState().runToastAction())
    expect(S().queue).toEqual(queue)
    act(() => btn(host, 'Skip US W1 D2').click())
    dayOverrideSheet(todayISO())
    click(btn(renderTop(), 'Bring back US W1 D2'))
    expect(S().queue).toEqual(queue)
  })

  it('Skip and Bring back sit beside the row\'s own button, never inside it, and do not pick the row', () => {
    setS({ queue: { ...queue, skipped: [{ id: 'd1', at: SINCE + 1000 }] } })
    dayOverrideSheet(todayISO())
    const host = renderTop()
    expect(host.querySelectorAll('button button, [role="button"] button, button [role="button"], [role="button"] [role="button"]')).toHaveLength(0)
    for (const [name, label] of [['US W1 D1', 'Bring back US W1 D1'], ['US W1 D2', 'Skip US W1 D2']]) {
      const row = rowOf(host, name)
      expect(row.getAttribute('role')).toBeNull()
      expect([...row.querySelectorAll('button')]).toEqual([tapOf(host, name), btn(host, label)])
    }
    click(btn(host, 'Bring back US W1 D1'))
    expect([useStore.getState().S.queue, useStore.getState().S.dayPlan]).toEqual([queue, {}])
    expect(useUI.getState().sheets).toHaveLength(1)
  })

  it('skipping the last session of your own loop starts the next round, and Undo puts the old one back', () => {
    const own = { queue: { ...queue, rotationId: 'r1' }, rotation: { id: 'r1', sequence: ['d1', 'd2'], label: '' }, dayPlan: { [daysFromToday(3)]: ['d2', 'own'] } }
    setS({ ...own, workouts: [logged('d1')] })
    try {
      dayOverrideSheet(todayISO())
      click(btn(renderTop(), 'Skip US W1 D2'))
      const S = () => useStore.getState().S
      expect(S().queue.since).toBeGreaterThan(SINCE)
      expect(S().dayPlan).toEqual({ [daysFromToday(3)]: ['own'] })
      act(() => useUI.getState().runToastAction())
      expect([S().queue, S().rotation, S().dayPlan]).toEqual([own.queue, own.rotation, own.dayPlan])
    } finally { useStore.setState(s => ({ S: { ...s.S, rotation: null } })) }
  })

  it('a session done this week cannot be planned again, and says so', () => {
    setS({ workouts: [logged('d1')] })
    dayOverrideSheet(daysFromToday(2))
    click(tapOf(renderTop(), 'US W1 D1'))
    expect(useStore.getState().S.dayPlan).toEqual({})
    expect(useUI.getState().toastMsg).toMatch(/^Already done this week/)
  })

  it('without a queue there is no heading and one plain list', () => {
    setS({ queue: null })
    dayOverrideSheet(todayISO())
    const host = renderTop()
    expect(heading(host)).toBeUndefined()
    expect(lists(host)).toEqual([['US W1 D1', 'US W1 D2', 'Core', 'Rest / skip this day']])
  })
})

describe('Several routines on one date', () => {
  const day = n => new Date(daysFromToday(n) + 'T12:00:00').getDay()
  const S = () => useStore.getState().S
  const several = host => act(() => [...host.querySelectorAll('.lrow')].find(b => b.textContent.includes('Several routines this day')).click())

  it('ticks a second routine for today only; the weekday plan stays', () => {
    const week = { [day(0)]: ['d1'], [day(1)]: ['d2'] }
    setS({ queue: null, week })
    dayOverrideSheet(todayISO())
    const host = renderTop()
    several(host)
    act(() => tapOf(host, 'Core').click())
    expect(S().dayPlan).toEqual({ [todayISO()]: ['d1', 'own'] })
    expect(S().week).toEqual(week)
    expect(useUI.getState().sheets).toHaveLength(1)
    expect(tapOf(host, 'Core').getAttribute('aria-pressed')).toBe('true')
    // back to what the week says is no change at all
    act(() => tapOf(host, 'Core').click())
    expect(S().dayPlan).toEqual({})
    // nothing ticked is a day off
    act(() => tapOf(host, 'US W1 D1').click())
    expect(S().dayPlan).toEqual({ [todayISO()]: 'rest' })
    act(() => btn(host, 'Done').click())
    expect(useUI.getState().sheets).toHaveLength(0)
  })

  it('a day that has several opens with the ticks', () => {
    setS({ queue: null, dayPlan: { [todayISO()]: ['d2', 'own'] } })
    dayOverrideSheet(todayISO())
    const host = renderTop()
    expect(header(host)).toContain('changed for this day')
    expect(['US W1 D1', 'US W1 D2', 'Core'].map(n => tapOf(host, n).getAttribute('aria-pressed'))).toEqual(['false', 'true', 'true'])
  })

  it('a day moves to another date with everything on it', () => {
    setS({ queue: null, week: { [day(0)]: ['d1', 'own'], [day(2)]: ['d2'] } })
    dayOverrideSheet(todayISO())
    const host = renderTop()
    const field = host.querySelector('[data-datefield]')
    expect(field.value).toBe(todayISO())
    act(() => field.click())
    const picker = renderTop()
    const target = new Date(daysFromToday(2) + 'T12:00:00')
    if (target.getMonth() !== new Date(todayISO() + 'T12:00:00').getMonth()) act(() => btn(picker, 'Next month').click())
    act(() => [...picker.querySelectorAll('button')].find(b => b.textContent.trim() === String(target.getDate())).click())
    expect(S().dayPlan).toEqual({ [todayISO()]: 'rest', [daysFromToday(2)]: ['d2', 'd1', 'own'] })
  })

  describe('a day that has passed', () => {
    const yesterday = daysFromToday(-1)
    const week = { [day(-1)]: ['d1'] }
    const tap = name => { dayOverrideSheet(yesterday); const host = renderTop(); click(tapOf(host, name)) }

    it('a routine, rest and back to the week can still be picked, as before', () => {
      setS({ queue: null, week })
      tap('Core')
      expect(S().dayPlan).toEqual({ [yesterday]: 'own' })
      expect(useUI.getState().toastMsg).toBe(`Core planned for ${fmtDate(yesterday)}`)
      tap('Rest / skip this day')
      expect(S().dayPlan).toEqual({ [yesterday]: 'rest' })
      expect(useUI.getState().toastMsg).toBe(`${fmtDate(yesterday)} set to rest`)
      tap('Back to weekly plan')
      expect(S().dayPlan).toEqual({})
      expect(useUI.getState().toastMsg).toBe('Back to weekly plan')
      expect(S().week).toEqual(week)
      expect(useUI.getState().sheets).toHaveLength(0)
    })

    it('a list it holds gives way to the one picked; no move and no several there', () => {
      setS({ queue: null, week, dayPlan: { [yesterday]: ['d2', 'own'] } })
      dayOverrideSheet(yesterday)
      const host = renderTop()
      expect(host.querySelector('[data-datefield]')).toBeNull()
      expect(host.textContent).not.toContain('Several routines this day')
      expect(tapOf(host, 'Core').getAttribute('aria-pressed')).toBeNull()
      click(tapOf(host, 'US W1 D2'))
      expect(S().dayPlan).toEqual({ [yesterday]: 'd2' })
    })

    it('a coach week\'s session can be picked like any other routine, as before, without Skip', () => {
      setS({ workouts: [logged('d1')] })
      dayOverrideSheet(yesterday)
      const host = renderTop()
      expect(heading(host)).toBe('Coach week')
      expect(lists(host)).toEqual([['US W1 D2'], ['US W1 D1', 'Core', 'Rest / skip this day']])
      expect(btn(host, 'Skip US W1 D2')).toBeUndefined()
      expect(host.querySelector('[data-datefield]')).toBeNull()
      expect(host.textContent).not.toContain('Several routines this day')
      click(tapOf(host, 'US W1 D2'))
      expect([S().dayPlan, S().queue]).toEqual([{ [yesterday]: 'd2' }, queue])
      expect(useUI.getState().toastMsg).toBe(`US W1 D2 planned for ${fmtDate(yesterday)}`)
      tap('Core')
      expect([S().dayPlan, S().queue]).toEqual([{ [yesterday]: 'own' }, queue])
    })

    it('your own loop\'s routines can be picked as before, without Skip', () => {
      setS({ queue: { ...queue, rotationId: 'r1' }, rotation: { id: 'r1', sequence: ['d1', 'd2'], label: '' } })
      try {
        dayOverrideSheet(yesterday)
        const host = renderTop()
        expect(lists(host)).toEqual([['US W1 D1', 'US W1 D2'], ['Core', 'Rest / skip this day']])
        expect(btn(host, 'Skip US W1 D1')).toBeUndefined()
        click(tapOf(host, 'US W1 D2'))
        expect(S().dayPlan).toEqual({ [yesterday]: 'd2' })
      } finally { useStore.setState(s => ({ S: { ...s.S, rotation: null } })) }
    })
  })
})
