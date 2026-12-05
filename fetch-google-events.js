// Adds the events Google shows in its "Events" box for each town in google-towns.json.
// Uses SerpApi's Google Events search (free plan: 250 searches a month).
// Runs after fetch-events.js and adds its events into docs/events.json.
//
// Run:  node fetch-google-events.js
// Needs the SERPAPI_KEY secret. Without it, it just re-adds the last saved Google events.
// Each town is searched at most once every SEARCH_EVERY_DAYS days (default 2) to stay inside the free plan.

import fs from 'node:fs/promises';
import { friendlyWhen } from './ics.js';

const KEY = process.env.SERPAPI_KEY || '';
const EVERY_DAYS = Number(process.env.SEARCH_EVERY_DAYS || 2);
const MAX_SEARCHES = Number(process.env.MAX_SEARCHES || 30); // per run, a safety cap
// Optional: only search on certain weekdays (New York time), e.g. SEARCH_DAYS="Tue,Fri".
// On other days, the saved Google events are simply re-added.
const SEARCH_DAYS = (process.env.SEARCH_DAYS || '').split(',').map(s => s.trim().slice(0, 3).toLowerCase()).filter(Boolean);
const TZ = 'America/New_York';
const UA = 'FamilyEventsBot/0.1 (Kinlight family app)';
const here = p => new URL(p, import.meta.url);
const OUT = process.env.OUT ? new URL(process.env.OUT.replace(/\/?$/, '/'), `file://${process.cwd()}/`) : here('./docs/');
const TOWNS_FILE = process.env.TOWNS ? new URL(process.env.TOWNS, `file://${process.cwd()}/`) : here('./google-towns.json');
const CACHE_FILE = new URL('google-cache.json', OUT);

const FAMILY = /\b(family|families|kids?|child(ren)?|teens?|tweens?|toddlers?|bab(y|ies)|story ?time|santa|holiday|tree lighting|parade|festival|crafts?|all ages|puppet|magic show|zoo|museum)\b/i;
const ADULTS_ONLY = /\b(21\+|18\+|adults? only|wine|beer|brewery|cocktail|bar crawl|comedy club|burlesque|nightclub|singles)\b/i;
const FREE = /\bfree\b/i;
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const wait = ms => new Promise(r => setTimeout(r, ms));
const readJSON = async (u, fallback) => { try { return JSON.parse(await fs.readFile(u, 'utf8')); } catch { return fallback; } };

// New York wall-clock time -> real moment in time
function nyToMs(y, mo, d, h = 0, mi = 0) {
  const guess = Date.UTC(y, mo, d, h, mi);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(new Date(guess)).map(p => [p.type, p.value]));
  const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
  return guess - (shown - guess);
}

// Google gives dates like "Dec 6" and times like "Sat, Dec 6, 10 AM – 12 PM". Turn them into times.
function parseWhen(ev, now) {
  const text = `${ev.date?.start_date || ''} | ${ev.date?.when || ''}`;
  const md = text.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/i);
  if (!md) return null;
  const mo = MONTHS[md[1].toLowerCase().slice(0, 3)], d = +md[2];
  const today = new Date(now);
  let y = today.getUTCFullYear();
  if (mo < today.getUTCMonth() - 1) y++; // "Jan 5" seen in December means next year
  const whenText = ev.date?.when || '';
  const to24 = t => { let h = +t[1] % 12; if (t[3].toLowerCase() === 'p') h += 12; return [h, +(t[2] || 0)]; };
  let times = [];
  // A range like "5 – 7 PM" or "10:30 AM – 12 PM": the first time borrows AM/PM from the second if it has none
  const range = whenText.match(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?m?\.?\s*[–—-]\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?/i);
  if (range) times = [[null, range[1], range[2], range[3] || range[6]], [null, range[4], range[5], range[6]]];
  else times = [...whenText.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\b/gi)];
  if (!times.length) {
    const start = nyToMs(y, mo, d);
    return { start, end: start + 86400000, allDay: true };
  }
  const [h1, m1] = to24(times[0]);
  const start = nyToMs(y, mo, d, h1, m1);
  let end = start + 3600000;
  if (times[1]) { const [h2, m2] = to24(times[1]); end = nyToMs(y, mo, d, h2, m2); if (end <= start) end += 86400000; }
  return { start, end, allDay: false };
}

async function geocode(town) {
  const url = `https://nominatim.openstreetmap.org/search?format=json&countrycodes=us&limit=1&q=${encodeURIComponent(town)}`;
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  const [hit] = r.ok ? await r.json() : [];
  await wait(1100);
  return hit ? { lat: Math.round(+hit.lat * 1e4) / 1e4, lon: Math.round(+hit.lon * 1e4) / 1e4 } : null;
}

async function searchGoogleEvents(town) {
  const params = new URLSearchParams({ engine: 'google_events', q: `Events in ${town}`, hl: 'en', gl: 'us', api_key: KEY });
  const r = await fetch(`https://serpapi.com/search.json?${params}`, { headers: { 'User-Agent': UA } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.error) throw new Error(data.error || `HTTP ${r.status}`);
  return data.events_results || [];
}

const now = Date.now();
const towns = await readJSON(TOWNS_FILE, []);
const cache = await readJSON(CACHE_FILE, { towns: {} });
let searchesUsed = 0, townsChanged = false;
const todayNY = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(new Date(now)).toLowerCase();
const searchDay = !SEARCH_DAYS.length || SEARCH_DAYS.includes(todayNY);
if (KEY && !searchDay) console.log(`Today is ${todayNY}; Google searches only run on ${SEARCH_DAYS.join(', ')}. Re-adding saved Google events.`);
const report = [];

if (!KEY) console.log('No SERPAPI_KEY set, so no new Google searches. Re-adding the last saved Google events.');

for (const t of towns) {
  if (typeof t.lat !== 'number') {
    const g = await geocode(t.town).catch(() => null);
    if (g) { Object.assign(t, g); townsChanged = true; }
  }
  const saved = cache.towns[t.town];
  const due = SEARCH_DAYS.length
    ? searchDay && (!saved || now - Date.parse(saved.searched) > 12 * 3600000)   // search day: once per day
    : !saved || now - Date.parse(saved.searched) > EVERY_DAYS * 86400000 - 3600000;
  if (!KEY || !due || searchesUsed >= MAX_SEARCHES) {
    report.push({ town: t.town, status: saved ? `saved from ${saved.searched.slice(0, 10)}` : 'not searched yet', events: saved?.events.length || 0 });
    continue;
  }
  try {
    const results = await searchGoogleEvents(t.town);
    searchesUsed++;
    const events = [];
    for (const ev of results) {
      const when = parseWhen(ev, now);
      if (!when) continue;
      const desc = (ev.description || '').trim();
      const text = `${ev.title} ${desc} ${ev.venue?.name || ''}`;
      if (ADULTS_ONLY.test(text)) continue;
      const ticket = (ev.ticket_info || [])[0];
      events.push({
        id: `google-${Buffer.from(`${ev.title}|${when.start}`).toString('base64url').slice(0, 24)}`,
        title: ev.title,
        start: new Date(when.start).toISOString(),
        end: new Date(when.end).toISOString(),
        allDay: when.allDay,
        location: [ev.venue?.name, ...(ev.address || [])].filter(Boolean).join(', '),
        town: t.town.replace(/,.*$/, ''),
        county: t.county || '',
        lat: t.lat ?? null,
        lon: t.lon ?? null,
        description: desc.slice(0, 1500),
        url: ev.link || ticket?.link || '',
        image: ev.thumbnail || ev.image || '',
        family: FAMILY.test(text),
        free: FREE.test(text) || /free/i.test(ticket?.source || ''),
        source: { id: 'google', name: ticket?.source ? `Found on Google (via ${ticket.source})` : 'Found on Google', kind: 'found', type: 'google', page: ev.link || '' },
      });
    }
    cache.towns[t.town] = { searched: new Date(now).toISOString(), events };
    report.push({ town: t.town, status: 'searched', events: events.length });
    await wait(1000);
  } catch (e) {
    report.push({ town: t.town, status: `error: ${e.message}`, events: saved?.events.length || 0 });
  }
}

// Merge saved Google events into events.json, skipping past events and ones the calendars already have.
const file = await readJSON(new URL('events.json', OUT), { events: [] });
const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40);
const have = new Set(file.events.map(e => `${norm(e.title)}|${e.start?.slice(0, 10)}`));
let added = 0;
for (const { events } of Object.values(cache.towns)) {
  for (const ev of events) {
    if (Date.parse(ev.end) < now) continue;
    const k = `${norm(ev.title)}|${ev.start.slice(0, 10)}`;
    if (have.has(k)) continue;
    have.add(k);
    file.events.push({ ...ev, when: friendlyWhen(Date.parse(ev.start), Date.parse(ev.end), ev.allDay) });
    added++;
  }
}
for (const [town, c] of Object.entries(cache.towns)) for (const ev of file.events) if (ev.source?.id === 'google' && town.startsWith(ev.town)) ev.lastChecked = c.searched;
file.events.sort((a, b) => a.start.localeCompare(b.start));
file.count = file.events.length;

await fs.writeFile(new URL('events.json', OUT), JSON.stringify(file, null, 1));
await fs.writeFile(CACHE_FILE, JSON.stringify(cache, null, 1));
if (townsChanged) await fs.writeFile(TOWNS_FILE, JSON.stringify(towns, null, 2) + '\n');
console.table(report);
console.log(`Google searches used this run: ${searchesUsed}. Added ${added} Google events. events.json now has ${file.count} events.`);
