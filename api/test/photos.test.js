/* photos.js: stills only, newest first, one profile's folder per lookup, gone with the profile. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPhotoStore, cleanDay, cleanNote, PHOTO_MAX_BYTES } from '../photos.js';
import { createFileStorage } from '../storage.js';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 1)]);
const tmp = () => createFileStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'photos-')));
const bytes = async f => { const out = []; for await (const c of f.stream()) out.push(c); return Buffer.concat(out); };

test('a photo is stored, listed newest day first, read back and deleted', async () => {
  const dir = tmp();
  let t = Date.UTC(2026, 11, 1);
  const store = createPhotoStore(dir, { now: () => (t += 1000) });
  const a = store.add('sam', JPEG, { d: '2026-11-20', note: '  front  ' });
  const b = store.add('sam', PNG, { d: '2026-12-01' });
  assert.equal(a.mime, 'image/jpeg');
  assert.equal(a.note, 'front');
  assert.equal(b.mime, 'image/png');
  assert.deepEqual(store.list('sam').map(p => p.id), [b.id, a.id]);
  const f = await store.file('sam', a.id);
  assert.equal(f.mime, 'image/jpeg');
  assert.deepEqual(await bytes(f), JPEG);
  assert.equal(await store.file('alex', a.id), null, 'another profile never finds it');
  assert.equal(store.remove('sam', a.id), true);
  assert.equal(store.remove('sam', a.id), false);
  assert.equal(await store.file('sam', a.id), null);
  store.removeUser('sam');
  assert.deepEqual(store.list('sam'), []);
});

test('only stills, within the cap, are taken', async () => {
  const store = createPhotoStore(tmp());
  assert.equal(store.add('sam', Buffer.alloc(0)), 'empty');
  assert.equal(store.add('sam', Buffer.from('GIF89a' + 'x'.repeat(40))), 'not-image');
  assert.equal(store.add('sam', Buffer.from('<html>hello</html>')), 'not-image');
  assert.equal(store.add('sam', Buffer.concat([JPEG, Buffer.alloc(PHOTO_MAX_BYTES)])), 'too-big');
  assert.equal(await store.file('sam', '../../db'), null);
});

test('day and note are cleaned', () => {
  const now = Date.UTC(2026, 11, 13, 10);
  assert.equal(cleanDay('2026-12-01', now), '2026-12-01');
  assert.equal(cleanDay('yesterday', now), '2026-12-13');
  assert.equal(cleanDay(null, now), '2026-12-13');
  assert.equal(cleanNote('x'.repeat(400)).length, 280);
  assert.equal(cleanNote(5), '');
});
