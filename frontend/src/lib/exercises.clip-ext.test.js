import { afterEach, describe, expect, it, vi } from 'vitest'

// The Android release shows its animations as animated WebP images (VITE_CLIP_EXT=webp); every
// other build keeps the MP4 loops.
describe('gifSrc and VITE_CLIP_EXT', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules() })
  const ex = { id: '0025', img: '0025.webp', gif: '0025.mp4', fv: '9025' }

  it('names MP4 loops by default', async () => {
    const { gifSrc, isVideoSrc } = await import('./exercises.js')
    expect(gifSrc(ex, 'male')).toBe('exercise-media/clip/0025.mp4')
    expect(gifSrc(ex, 'female')).toBe('exercise-media/clip/9025.mp4')
    expect(isVideoSrc(gifSrc(ex, 'male'))).toBe(true)
  })

  it('names animated WebP images in the Android release', async () => {
    vi.stubEnv('VITE_CLIP_EXT', 'webp')
    const { gifSrc, imgSrc, isVideoSrc } = await import('./exercises.js')
    expect(gifSrc(ex, 'male')).toBe('exercise-media/clip/0025.webp')
    expect(gifSrc(ex, 'female')).toBe('exercise-media/clip/9025.webp')
    expect(isVideoSrc(gifSrc(ex, 'male'))).toBe(false)
    expect(imgSrc(ex, 'male')).toBe('exercise-media/still/0025.webp')
    // a fork's GIF stays a GIF
    expect(gifSrc({ ...ex, gif: '0025.gif', fv: undefined }, 'male')).toBe('exercise-media/clip/0025.gif')
  })
})

// nginx and the service worker keep media by URL for good, so the web build asks for a drawing
// whose file was replaced (REDRAWN, the 3D clips) under a new one.
describe('replaced drawings', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules() })
  const urls = async env => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
    const { gifSrc, imgSrc, isVideoSrc } = await import('./exercises.js')
    const { REDRAWN, EXDB } = await import('./exercises-data.js')
    const redrawn = EXDB.find(e => REDRAWN.includes(e.id) && REDRAWN.includes(e.fv))
    const kept = EXDB.find(e => e.id < '12019' && !REDRAWN.includes(e.id) && !e.fv && !e.mv)
    return { redrawn, kept, gifSrc, imgSrc, isVideoSrc }
  }

  it('get a new URL in the web build, both figures, and the others keep theirs', async () => {
    const { redrawn, kept, gifSrc, imgSrc, isVideoSrc } = await urls({ PROD: true })
    expect(imgSrc(redrawn, 'male')).toBe(`exercise-media/still/${redrawn.id}.webp?v=2`)
    expect(gifSrc(redrawn, 'female')).toBe(`exercise-media/clip/${redrawn.fv}.mp4?v=2`)
    expect(isVideoSrc(gifSrc(redrawn, 'male'))).toBe(true)
    expect(imgSrc(kept, 'male')).toBe(`exercise-media/still/${kept.id}.webp`)
  })

  it('keep the plain path in the phone app, whose bundle has the files', async () => {
    const { redrawn, gifSrc, imgSrc } = await urls({ PROD: true, VITE_MOBILE: '1' })
    expect(imgSrc(redrawn, 'male')).toBe(`exercise-media/still/${redrawn.id}.webp`)
    expect(gifSrc(redrawn, 'male')).toBe(`exercise-media/clip/${redrawn.id}.mp4`)
  })
})
