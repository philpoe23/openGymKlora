// Klora: the trainer's own video per exercise (GET /api/exercise-videos, api/training.js). Where
// the app would show the built-in demo, her link shows instead. These are the pure halves: what
// counts as a link, and how a YouTube one plays in the page.

const MAX = 500

/** The link tidied for saving, or null when it is not an http(s) address. '' clears. */
export function cleanVideoUrl(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  if (s.length > MAX || /\s/.test(s)) return null
  let u
  try { u = new URL(s) } catch { return null }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (!u.hostname || !u.hostname.includes('.') && u.hostname !== 'localhost') return null
  return u.href
}

export const isVideoUrl = raw => !!cleanVideoUrl(raw)

const YT_ID = /^[A-Za-z0-9_-]{11}$/

/** The YouTube video id of a watch, short, shorts, live or embed link; null for anything else. */
export function youtubeId(raw) {
  let u
  try { u = new URL(String(raw || '')) } catch { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const host = u.hostname.replace(/^(www|m|music)\./, '')
  let id = null
  if (host === 'youtu.be') id = u.pathname.split('/')[1]
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const parts = u.pathname.split('/').filter(Boolean)
    if (parts[0] === 'watch') id = u.searchParams.get('v')
    else if (['embed', 'shorts', 'live', 'v'].includes(parts[0])) id = parts[1]
  }
  return id && YT_ID.test(id) ? id : null
}

/** YouTube's standard embed address for a link it can play in the page, else null. */
export function videoEmbedUrl(raw) {
  const id = youtubeId(raw)
  return id ? `https://www.youtube-nocookie.com/embed/${id}?rel=0&playsinline=1` : null
}

/** The site a link goes to, for the card's small print ("youtube.com", "vimeo.com"). */
export function videoHost(raw) {
  try { return new URL(String(raw)).hostname.replace(/^www\./, '') } catch { return '' }
}
