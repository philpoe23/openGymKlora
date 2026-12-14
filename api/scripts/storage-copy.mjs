#!/usr/bin/env node
// Copies everything the API keeps in PocketBase back out into files, in the layout STORAGE=json
// reads: db.json, state-<uid>.json, training-<uid>.json, the libraries, audit.log and photos/.
// The way back from PocketBase, and a plain-file export to keep beside its own backups.
//
//   node scripts/storage-copy.mjs --out /data-export
//
// Reads POCKETBASE_URL, PB_ADMIN_EMAIL and PB_ADMIN_PASSWORD like the API does. Stop the API first
// (or accept that writes made while this runs may be missed). The folder must be new or empty
// unless --force is given. To go back to files: copy `secret`, `vapid.json`, coach files and
// uploads/ from the old DATA_DIR into the exported folder, point DATA_DIR at it, set STORAGE=json.
// Inside the api container: docker compose exec api node scripts/storage-copy.mjs --out /data/export
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createFileStorage, createPocketBaseStorage } from '../storage.js';

const args = process.argv.slice(2);
const out = args[args.indexOf('--out') + 1];
if (!args.includes('--out') || !out) {
  console.error('usage: node scripts/storage-copy.mjs --out <folder> [--force]');
  process.exit(2);
}
fs.mkdirSync(out, { recursive: true });
if (fs.readdirSync(out).length && !args.includes('--force')) {
  console.error(`${out} is not empty; pass --force to write into it anyway`);
  process.exit(2);
}

const pb = await createPocketBaseStorage({
  url: process.env.POCKETBASE_URL || 'http://pocketbase:8090',
  email: process.env.PB_ADMIN_EMAIL,
  password: process.env.PB_ADMIN_PASSWORD,
  waitMs: 10000,
  backupCron: ''
});
const files = createFileStorage(out);

let docs = 0;
for (const key of pb.keys('')) {
  if (key.startsWith('_klora/')) continue;
  files.write(key, pb.read(key));
  docs++;
}
let photos = 0;
for (const key of pb.blobKeys('')) {
  const b = await pb.blob(key);
  if (!b) { console.warn('missing in PocketBase, skipped:', key); continue; }
  const file = path.join(out, ...key.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await pipeline(b.stream(), fs.createWriteStream(file, { mode: 0o600 }));
  photos++;
}
console.log(`wrote ${docs} documents and ${photos} photos to ${out}`);
