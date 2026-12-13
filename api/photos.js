/* Progress photos: a client's own pictures of themselves over time, kept on the server so they
 * survive a lost phone and the trainer can look back over them with the client.
 *
 *   DATA_DIR/photos/<uid>/index.json      [{ id, d, t, note, mime, size }], newest first
 *   DATA_DIR/photos/<uid>/<id>.<ext>      the bytes, 0600
 *
 * Kept apart from uploads/ (media.js) on purpose: that store forgets any blob the state document
 * stops naming, and a photo is named by nothing in the state. Like media.js it never decodes an
 * image: the magic bytes decide what a file is (sniffMedia), and only stills are taken. The phone
 * shrinks and re-encodes before it sends. The directory is the access check: every lookup is in
 * one profile's own folder, by an id this module made.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sniffMedia } from './media.js';

// Under the 5 MB nginx puts on every /api/ body (web/nginx.conf.template); a phone sends ~0.5 MB.
export const PHOTO_MAX_BYTES = 4 * 1024 * 1024;
export const PHOTO_MAX_COUNT = 500;
const STILLS = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ID_RE = /^[0-9a-f]{24}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const safeUid = uid => String(uid || '').replace(/[^a-zA-Z0-9_-]/g, '');

/** The note a photo keeps: a string, trimmed, at most 280 characters. */
export function cleanNote(v) {
  return typeof v === 'string' ? v.trim().slice(0, 280) : '';
}

/** The day a photo is filed under: a real YYYY-MM-DD, or today's (UTC) from `now`. */
export function cleanDay(v, now) {
  if (typeof v === 'string' && DAY_RE.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'))) return v;
  return new Date(now).toISOString().slice(0, 10);
}

export function createPhotoStore(dataDir, write, { now = Date.now } = {}) {
  const root = path.join(dataDir, 'photos');
  const dirOf = uid => path.join(root, safeUid(uid));
  const indexOf = uid => path.join(dirOf(uid), 'index.json');

  function list(uid) {
    if (!safeUid(uid)) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(indexOf(uid), 'utf8'));
      return Array.isArray(raw) ? raw.filter(p => p && ID_RE.test(p.id) && STILLS.has(p.mime)) : [];
    } catch { return []; }
  }

  function save(uid, photos) {
    fs.mkdirSync(dirOf(uid), { recursive: true, mode: 0o700 });
    photos.sort((a, b) => (b.d === a.d ? b.t - a.t : b.d < a.d ? -1 : 1));
    write(indexOf(uid), JSON.stringify(photos));
  }

  const fileName = p => `${p.id}.${p.mime === 'image/png' ? 'png' : p.mime === 'image/webp' ? 'webp' : 'jpg'}`;

  return {
    list,

    /** Adds `buf` as a photo. → the photo, or 'empty' | 'too-big' | 'not-image' | 'full'. */
    add(uid, buf, { d, note } = {}) {
      if (!safeUid(uid)) return 'not-image';
      if (!buf || !buf.length) return 'empty';
      if (buf.length > PHOTO_MAX_BYTES) return 'too-big';
      const kind = sniffMedia(buf.subarray(0, 64));
      if (!kind || !STILLS.has(kind.mime)) return 'not-image';
      const photos = list(uid);
      if (photos.length >= PHOTO_MAX_COUNT) return 'full';
      const t = now();
      const photo = { id: crypto.randomBytes(12).toString('hex'), d: cleanDay(d, t), t, note: cleanNote(note), mime: kind.mime, size: buf.length };
      fs.mkdirSync(dirOf(uid), { recursive: true, mode: 0o700 });
      write(path.join(dirOf(uid), fileName(photo)), buf);
      photos.push(photo);
      save(uid, photos);
      return photo;
    },

    /** The file of one photo → { path, mime, size }, or null. */
    file(uid, id) {
      if (!ID_RE.test(String(id || ''))) return null;
      const p = list(uid).find(x => x.id === id);
      if (!p) return null;
      const f = path.join(dirOf(uid), fileName(p));
      try { return { path: f, mime: p.mime, size: fs.statSync(f).size }; } catch { return null; }
    },

    /** Removes one photo. → true when there was one. */
    remove(uid, id) {
      const photos = list(uid);
      const p = photos.find(x => x.id === id);
      if (!p) return false;
      save(uid, photos.filter(x => x !== p));
      try { fs.unlinkSync(path.join(dirOf(uid), fileName(p))); } catch { /* already gone */ }
      return true;
    },

    /** Every photo of a profile, folder and all (the profile is being deleted). */
    removeUser(uid) {
      if (!safeUid(uid)) return;
      fs.rmSync(dirOf(uid), { recursive: true, force: true });
    }
  };
}
