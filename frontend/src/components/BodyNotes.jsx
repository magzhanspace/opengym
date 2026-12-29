import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { fmtDate } from '../lib/format.js'
import { bodyNoteLine, openBodyNotes, withBodyNote } from '../lib/body-notes.js'
import Icon from './Icon.jsx'
import { Button } from './ui.jsx'

// The open notes on how you feel and what hurts (lib/body-notes.js), told to an assistant and shown
// where you train: one line on Home and in the running workout, with its own button to put it away.
// Several open: the newest, "+2", and the rest a tap away.

function putAway(id) {
  useStore.getState().update(s => { s.bodyNotes = withBodyNote(s.bodyNotes, id, { resolved: true }) })
  useUI.getState().toast(t('Note put away'), {
    action: t('Undo'),
    onAction: () => useStore.getState().update(s => { s.bodyNotes = withBodyNote(s.bodyNotes, id, { resolved: false }) }),
  })
}

function BodyNotesList({ close }) {
  const S = useStore(s => s.S)
  const notes = openBodyNotes(S)
  return <>
    <h3>{t('How you feel')}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{t('These notes stay with every workout until you put them away. They change nothing in your plan.')}</div>
    {notes.length ? <div className="list">{notes.map(n => <div key={n.id} className="item bnote-item">
      <div className="grow"><div className="bnote-full">{bodyNoteLine(n)}</div><div className="ss">{fmtDate(n.d)}</div></div>
      <Button size="sm" variant="tinted" onClick={() => putAway(n.id)} style={{ width: 'auto', flex: 'none' }}>{t('It’s over')}</Button>
    </div>)}</div> : <div className="empty">{t('No open notes.')}</div>}
    <div style={{ height: 14 }} /><Button onClick={close}>{t('Done')}</Button>
  </>
}
export const bodyNotesSheet = () => useUI.getState().openSheet(close => <BodyNotesList close={close} />)

export default function BodyNotesLine() {
  const notes = openBodyNotes(useStore(s => s.S))
  if (!notes.length) return null
  const line = bodyNoteLine(notes[0])
  return <div className="bnote" role="note">
    <button type="button" className="bnote-t" onClick={bodyNotesSheet} aria-label={t('How you feel') + ': ' + line + (notes.length > 1 ? ` +${notes.length - 1}` : '')}>
      <Icon name="heart" /><span className="bnote-line">{line}</span>{notes.length > 1 && <span className="bnote-n">+{notes.length - 1}</span>}
    </button>
    <button type="button" className="iconbtn bnote-x" aria-label={t('It’s over') + ': ' + line} onClick={() => putAway(notes[0].id)}><Icon name="check" /></button>
  </div>
}
