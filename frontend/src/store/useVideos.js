// Klora: the trainer's exercise videos, read once per signed-in profile and kept current over
// the realtime stream (`videos` when she sets or clears one, `connect` to re-read after a drop).
// lib/exercise-videos.js holds the pure part; this is the shared copy the screens read.
import { create } from 'zustand'
import { api } from '../lib/api.js'
import { subscribe } from '../lib/realtime.js'
import { useStore } from './useStore.js'
import { useEffect } from 'react'

export const useVideos = create(() => ({ map: {}, howto: {}, owner: null }))

let loading = null
let live = false

function load(owner) {
  if (loading) return loading
  loading = api('/api/exercise-videos')
    .then(d => { if (useStore.getState().user?.id === owner) useVideos.setState({ map: d?.videos || {}, howto: d?.howto || {}, owner }) })
    .catch(() => { /* an older server, or offline: the built-in demos stay */ })
    .finally(() => { loading = null })
  return loading
}

function listen() {
  if (live) return
  live = true
  subscribe('connect', () => { const id = useStore.getState().user?.id; if (id) load(id) })
  subscribe('howto', d => {
    if (!d || typeof d.id !== 'string') return
    useVideos.setState(s => {
      const howto = { ...s.howto }
      if (Array.isArray(d.steps) && d.steps.length) howto[d.id] = d.steps; else delete howto[d.id]
      return { howto }
    })
  })
  subscribe('videos', d => {
    if (!d || typeof d.id !== 'string') return
    useVideos.setState(s => {
      const map = { ...s.map }
      if (d.url) map[d.id] = d.url; else delete map[d.id]
      return { map }
    })
  })
}

/** Reads the map for the signed-in profile, the first time anyone asks. */
export function ensureVideos() {
  const id = useStore.getState().user?.id
  if (!id) return
  if (useVideos.getState().owner !== id) { useVideos.setState({ map: {}, howto: {}, owner: id }); load(id) }
  listen()
}

/** Her link for exercise `id`, or null. */
export function useExerciseVideo(id) {
  const uid = useStore(s => s.user?.id)
  useEffect(() => { if (uid) ensureVideos() }, [uid])
  return useVideos(s => (uid && id && s.owner === uid ? s.map[id] : null) || null)
}

/** Saves her link for `id` ('' clears it); the map updates at once, the stream tells the rest. */
export async function saveExerciseVideo(id, url) {
  const r = await api('/api/trainer/exercise-video', { method: 'POST', body: JSON.stringify({ id, url }) })
  useVideos.setState(s => {
    const map = { ...s.map }
    if (r?.url) map[id] = r.url; else delete map[id]
    return { map }
  })
  return r
}

/** Her own "How to" steps for exercise `id`, or null (the catalogue's then). */
export function useExerciseHowto(id) {
  const uid = useStore(s => s.user?.id)
  useEffect(() => { if (uid) ensureVideos() }, [uid])
  return useVideos(s => (uid && id && s.owner === uid ? s.howto[id] : null) || null)
}

/** Saves her steps for `id` (an empty list puts the catalogue's back). */
export async function saveExerciseHowto(id, steps) {
  const r = await api('/api/trainer/exercise-howto', { method: 'POST', body: JSON.stringify({ id, steps }) })
  useVideos.setState(s => {
    const howto = { ...s.howto }
    if (r?.steps?.length) howto[id] = r.steps; else delete howto[id]
    return { howto }
  })
  return r
}
