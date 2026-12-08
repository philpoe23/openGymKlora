import { describe, it, expect } from 'vitest'
import { cleanVideoUrl, isVideoUrl, youtubeId, videoEmbedUrl, videoHost } from './exercise-videos.js'

describe('the trainer\'s exercise video links', () => {
  it('keeps http(s) links and refuses everything else', () => {
    expect(cleanVideoUrl(' https://youtu.be/dQw4w9WgXcQ ')).toBe('https://youtu.be/dQw4w9WgXcQ')
    expect(cleanVideoUrl('http://example.com/v.mp4')).toBe('http://example.com/v.mp4')
    expect(cleanVideoUrl('')).toBe('')
    expect(cleanVideoUrl('   ')).toBe('')
    expect(cleanVideoUrl('javascript:alert(1)')).toBeNull()
    expect(cleanVideoUrl('data:text/html,hi')).toBeNull()
    expect(cleanVideoUrl('ftp://example.com/x')).toBeNull()
    expect(cleanVideoUrl('example.com/video')).toBeNull()
    expect(cleanVideoUrl('https://exa mple.com')).toBeNull()
    expect(cleanVideoUrl('https://' + 'a'.repeat(600) + '.com')).toBeNull()
    expect(isVideoUrl('https://vimeo.com/123')).toBe(true)
    expect(isVideoUrl('nope')).toBe(false)
  })
  it('finds the YouTube id in the usual link shapes', () => {
    const id = 'dQw4w9WgXcQ'
    for (const u of [
      `https://www.youtube.com/watch?v=${id}&t=10s`, `https://youtube.com/watch?v=${id}`, `https://m.youtube.com/watch?v=${id}`,
      `https://youtu.be/${id}?si=abc`, `https://www.youtube.com/shorts/${id}`, `https://www.youtube.com/embed/${id}`,
      `https://www.youtube.com/live/${id}`
    ]) expect(youtubeId(u), u).toBe(id)
    expect(youtubeId('https://vimeo.com/123456')).toBeNull()
    expect(youtubeId('https://www.youtube.com/watch?v=short')).toBeNull()
    expect(youtubeId('https://evil.com/watch?v=' + id)).toBeNull()
    expect(youtubeId('https://youtube.com.evil.com/watch?v=' + id)).toBeNull()
    expect(youtubeId(null)).toBeNull()
  })
  it('embeds only what YouTube plays in a page', () => {
    expect(videoEmbedUrl('https://youtu.be/dQw4w9WgXcQ')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&playsinline=1')
    expect(videoEmbedUrl('https://vimeo.com/1')).toBeNull()
  })
  it('names the site', () => {
    expect(videoHost('https://www.youtube.com/watch?v=x')).toBe('youtube.com')
    expect(videoHost('junk')).toBe('')
  })
})
