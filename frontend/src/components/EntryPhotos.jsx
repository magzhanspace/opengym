// Photos of the machine an exercise was done on (this fork, lib/entry-photos.js): the sheet that
// takes and shows them, and the strip of thumbnails under an exercise in the workout and in its
// history. The same ingest and local store as a workout's photos (useMediaPicker), so they are
// scrubbed, kept, uploaded and shown the same way.
import { useRef, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { sameWorkout } from '../lib/workout-date.js'
import { syncMedia } from '../lib/media-sync.js'
import {
  entryPhotosOf, attachEntryPhoto, detachEntryPhoto, addSavedEntryPhoto, removeSavedEntryPhoto, ENTRY_PHOTOS_MAX
} from '../lib/entry-photos.js'
import { useMediaPicker } from './CustomMediaField.jsx'
import { CustomThumb, MediaView } from './CustomMedia.jsx'
import { Button } from './ui.jsx'
import Icon from './Icon.jsx'

const toast = m => useUI.getState().toast(m)

/**
 * Opens the photo sheet of entry `entry`: of the session in progress, or of the saved workout `w`
 * when one is given (a photo added or removed afterwards, from History).
 */
export function entryPhotoSheet({ entry, w = null, title = '' }) {
  useUI.getState().openSheet(close => <EntryPhotoSheet entry={entry} w={w} title={title} close={close} />)
}

// The entry as the store holds it now.
const useEntry = (entry, w) => useStore(s => {
  if (w) return (s.S.workouts || []).find(x => x && sameWorkout(x, w))?.entries?.[entry] || null
  return s.S.active?.entries?.[entry] || null
})

function EntryPhotoSheet({ entry, w, title, close }) {
  const e = useEntry(entry, w)
  const update = useStore(s => s.update)
  const { pick, busy, busyLabel, warning, note, canAdd } = useMediaPicker()
  const cam = useRef(null)
  const lib = useRef(null)
  const [asking, setAsking] = useState(null)
  const photos = entryPhotosOf(e)
  const room = ENTRY_PHOTOS_MAX - photos.length

  const onFile = async ev => {
    const file = ev.target.files && ev.target.files[0]
    ev.target.value = ''   // picking the same file again still fires onChange
    if (!file) return
    const got = await pick(file)
    if (!got) return
    if (got.kind !== 'image') { toast(t('That’s a video. Take a photo of the machine.')); return }
    let res
    update(s => { res = w ? addSavedEntryPhoto(s, w, entry, got) : attachEntryPhoto(s, entry, got) })
    if (res === 'added') { toast(t('Photo saved with this exercise')); if (w) syncMedia({ force: true }) }
    else if (res === 'full') toast(t('Up to {0} photos per exercise.', ENTRY_PHOTOS_MAX))
    else if (res === 'gone') { toast(t('That exercise is gone.')); close() }
  }
  const remove = hash => {
    update(s => { if (w) removeSavedEntryPhoto(s, w, entry, hash); else detachEntryPhoto(s, entry, hash) })
    setAsking(null)
  }

  return <div className="ephoto-sheet">
    <h3 style={{ marginBottom: 4 }}>{t('Machine photo')}</h3>
    {title && <div className="muted small" style={{ marginBottom: 4 }}>{title}</div>}
    <div className="muted small" style={{ marginBottom: 12 }}>{t('The machine, its settings or the weight stack. Different gyms have different machines, so we can check the weights later.')}</div>
    {photos.map(m => <div key={m.hash} className="ephoto-item">
      <MediaView m={m} cls="exmedia" name={title} still />
      {asking === m.hash
        ? <div className="row" style={{ gap: 8, marginTop: 6 }}>
            <Button variant="ghost" size="sm" onClick={() => setAsking(null)}>{t('Cancel')}</Button>
            <Button variant="danger" size="sm" onClick={() => remove(m.hash)}>{t('Remove')}</Button>
          </div>
        : <Button variant="ghost" size="sm" icon="trash" style={{ marginTop: 6 }} onClick={() => setAsking(m.hash)}>{t('Remove photo')}</Button>}
    </div>)}
    {room > 0 && <div className="fv-film" style={{ marginTop: photos.length ? 12 : 0 }}>
      <Button variant="primary" icon={busy ? undefined : 'camera'} disabled={!canAdd} onClick={() => cam.current?.click()}>
        {busy ? busyLabel : t('Take a photo')}
      </Button>
      <Button icon="image" disabled={!canAdd} onClick={() => lib.current?.click()}>{t('Choose from your photos')}</Button>
    </div>}
    {room <= 0 && <div className="small dim fv-note">{t('Up to {0} photos per exercise.', ENTRY_PHOTOS_MAX)}</div>}
    <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={onFile} />
    <input ref={lib} type="file" accept="image/*" hidden onChange={onFile} />
    {warning && <div className="small dim fv-note">{warning}</div>}
    {note && <div className="small dim fv-note">{note}</div>}
  </div>
}

/** The thumbnails of an entry's photos, one button that opens its sheet. Nothing without photos. */
export function EntryPhotoStrip({ photos, onOpen, label }) {
  if (!photos || !photos.length) return null
  return <button type="button" className="ephoto-strip" data-swipe-ignore aria-label={label || t('Machine photo')} onClick={onOpen}>
    {photos.map(m => <span key={m.hash} className="ephoto-thumb"><CustomThumb ex={{ custom: true, media: m }} /></span>)}
    <Icon name="camera" />
  </button>
}
