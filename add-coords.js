// Adds map coordinates (and the county) to every source in sources.json, so the app can
// show only events within 10 miles of the family.
// Run:  node add-coords.js
// Uses OpenStreetMap's free address search. It's slow on purpose (1 lookup per second), as their rules ask.
// Safe to run again: sources that already have coordinates are skipped.

import fs from 'node:fs/promises';

const UA = 'FamilyEventsBot/0.1 (family activity app; one-time library address lookup)';
const file = process.env.SOURCES ? new URL(process.env.SOURCES, `file://${process.cwd()}/`) : new URL('./sources.json', import.meta.url);
const sources = JSON.parse(await fs.readFile(file, 'utf8'));
const wait = ms => new Promise(r => setTimeout(r, ms));

async function search(q) {
  const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=1&countrycodes=us&q=${encodeURIComponent(q)}`;
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const [hit] = await r.json();
  await wait(1100);
  return hit || null;
}

let done = 0, missing = 0;
for (const src of sources) {
  if (typeof src.lat === 'number' && typeof src.lon === 'number') continue;
  if (!src.town) { console.log(`– ${src.id}: no town listed, skipped`); continue; }
  const state = src.state || 'New Jersey';
  const tries = [
    `${src.name.replace(/\(.*?\)/g, '')}, ${src.town}, ${state}`, // the library or office itself
    `${src.town}, ${state}`,                                         // the town center, as a fallback
  ];
  let hit = null, used = '';
  for (const q of tries) {
    try { hit = await search(q); } catch (e) { console.log(`✗ ${src.id}: lookup failed (${e.message})`); break; }
    if (hit) { used = q === tries[0] ? 'building' : 'town center'; break; }
  }
  if (!hit) { missing++; console.log(`✗ ${src.id}: couldn't find "${src.town}"`); continue; }
  src.lat = Math.round(Number(hit.lat) * 10000) / 10000;
  src.lon = Math.round(Number(hit.lon) * 10000) / 10000;
  if (!src.county && hit.address?.county) src.county = hit.address.county.replace(/ County$/, '');
  done++;
  console.log(`✓ ${src.id}: ${src.town}, ${src.county || '?'} County (${used})`);
  await fs.writeFile(file, JSON.stringify(sources, null, 2) + '\n'); // save as we go
}

console.log(`\nAdded coordinates to ${done} source(s).${missing ? ` ${missing} couldn't be found; paste those lines to Claude.` : ''}`);
console.log('Next: node fetch-events.js');
