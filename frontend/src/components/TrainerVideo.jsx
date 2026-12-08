import { useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { useExerciseVideo, saveExerciseVideo } from '../store/useVideos.js'
import { cleanVideoUrl, videoEmbedUrl, videoHost } from '../lib/exercise-videos.js'
import { t, exerciseNameFor } from '../lib/i18n.js'
import Icon from './Icon.jsx'
import { Button } from './ui.jsx'

// Klora: the trainer's own video of an exercise, shown where the built-in demo would be. A
// YouTube link plays in the page (its standard embed, loaded only on a tap); any other link opens
// in a new tab. Media.jsx decides when this stands in for the demo.

export function TrainerVideoCard({ url, ex, compact }) {
  const [playing, setPlaying] = useState(false)
  const embed = videoEmbedUrl(url)
  const name = ex ? exerciseNameFor(ex) : ''
  if (embed && playing) return <div className={'kv-card kv-frame' + (compact ? ' compact' : '')}>
    {/* The page sends no referrer cross-site (nginx: same-origin), and YouTube's player refuses
        to start without one; this frame asks for the origin only. */}
    <iframe src={embed + '&autoplay=1'} title={name || t('Exercise video')} loading="lazy" referrerPolicy="strict-origin-when-cross-origin"
      allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
    <a className="kv-open" href={url} target="_blank" rel="noopener noreferrer"><Icon name="share" />{t('Open')}</a>
  </div>
  const body = <>
    <span className="kv-play" aria-hidden="true"><Icon name="play" /></span>
    <span className="kv-m">
      <span className="kv-t">{t('Watch Klora’s video')}</span>
      <span className="kv-s">{name ? name + ' · ' : ''}{videoHost(url)}</span>
    </span>
    {!embed && <Icon name="share" />}
  </>
  return embed
    ? <button type="button" className={'kv-card' + (compact ? ' compact' : '')} onClick={e => { e.stopPropagation(); setPlaying(true) }}>{body}</button>
    : <a className={'kv-card' + (compact ? ' compact' : '')} href={url} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}>{body}</a>
}

/** Her video for `ex` when there is one, else null (the caller shows the built-in demo). */
export function TrainerVideo({ ex, compact }) {
  const url = useExerciseVideo(ex?.id)
  return url ? <TrainerVideoCard url={url} ex={ex} compact={compact} /> : null
}

function VideoLinkSheet({ ex, close }) {
  const toast = useUI(s => s.toast)
  const current = useExerciseVideo(ex.id)
  const [value, setValue] = useState(current || '')
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const save = async url => {
    const clean = cleanVideoUrl(url)
    if (clean === null) { setErr('Paste a full link starting with https://'); return }
    setBusy(true); setErr(null)
    try {
      await saveExerciseVideo(ex.id, clean)
      toast(clean ? 'Video link saved. Your clients see it on this exercise' : 'Video link removed')
      close()
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  return <>
    <h3>Your video</h3>
    <div className="muted small" style={{ marginBottom: 14, lineHeight: 1.45 }}>
      A link to your own demo of <b>{exerciseNameFor(ex)}</b> (YouTube, Vimeo, Instagram, Google Drive…). Everyone sees it in place of the built-in animation.
    </div>
    <input className="input" type="url" inputMode="url" placeholder="https://youtu.be/…" maxLength={500} value={value} autoFocus
      onChange={e => { setValue(e.target.value); setErr(null) }} onKeyDown={e => { if (e.key === 'Enter') save(value) }} />
    {err && <div className="small" role="alert" style={{ color: 'var(--red)', marginTop: 8 }}>{err}</div>}
    {cleanVideoUrl(value) && <div style={{ marginTop: 12 }}><TrainerVideoCard url={cleanVideoUrl(value)} ex={ex} compact /></div>}
    <div style={{ height: 12 }} />
    <Button variant="primary" icon="check" disabled={busy || !value.trim() || value.trim() === current} onClick={() => save(value)}>Save link</Button>
    {current && <><div style={{ height: 8 }} /><Button variant="danger" icon="trash" disabled={busy} onClick={() => save('')}>Remove link</Button></>}
  </>
}
export const openVideoLinkSheet = ex => useUI.getState().openSheet(close => <VideoLinkSheet ex={ex} close={close} />)

/** The staff control: "Add your video" / "Change your video", for admins only. */
export function VideoLinkButton({ ex, size }) {
  const admin = useStore(s => !!s.user?.admin)
  const url = useExerciseVideo(ex?.id)
  if (!admin || !ex?.id) return null
  return <div className="kv-staff"><Button size={size} variant="tinted" icon="play" onClick={e => { e?.stopPropagation?.(); openVideoLinkSheet(ex) }}>
    {url ? 'Change your video link' : 'Add your video link'}</Button></div>
}
