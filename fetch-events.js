// STEP B: reads every feed in sources.json and writes one clean events list for the app.
// Run:  node fetch-events.js
// Output: docs/events.json (what the app reads) and docs/report.json (what worked, what didn't)

import fs from 'node:fs/promises';
import { parseICS, occurrences, friendlyWhen } from './ics.js';

const DAYS_AHEAD = 30;
const UA = 'FamilyEventsBot/0.1 (family activity app; daily calendar reader)';

const FAMILY = /\b(family|families|kids?|child(ren)?|teens?|tweens?|toddlers?|bab(y|ies)|story ?time|lego|crafts?|all ages|preschool|parents?|homework help|grades? [k\d]|ages? \d)\b/i;
const ADULTS_ONLY = /\b(adults? only|21\+|18\+|adult program|for adults|seniors? only)\b/i;
const FREE = /\bfree\b/i;

const SOURCES = process.env.SOURCES ? new URL(process.env.SOURCES, `file://${process.cwd()}/`) : new URL('./sources.json', import.meta.url);
const OUT = process.env.OUT ? new URL(process.env.OUT.replace(/\/?$/, '/'), `file://${process.cwd()}/`) : new URL('./docs/', import.meta.url);
const sources = JSON.parse(await fs.readFile(SOURCES, 'utf8'));
const now = Date.now();
const startOfToday = now - 86400000; // include today's all-day events
const until = now + DAYS_AHEAD * 86400000;

const clean = s => (s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

async function getFeed(url) {
  if (url.startsWith('file:')) return fs.readFile(new URL(url), 'utf8'); // for local testing
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/calendar, */*' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

const events = [];
const report = [];
for (const src of sources) {
  const urls = src.urls || [];
  if (!urls.length) { report.push({ source: src.id, status: 'no feed yet (run find-feeds.js, or this source needs the AI agent)', events: 0 }); continue; }
  let count = 0, errors = 0;
  for (const url of urls) {
    try {
      const list = parseICS(await getFeed(url));
      for (const ev of list) {
        if (ev.status === 'CANCELLED') continue;
        const title = clean(ev.title);
        if (!title) continue;
        const description = clean(ev.description);
        const blob = `${title} ${description} ${ev.categories || ''}`;
        const family = FAMILY.test(blob) && !ADULTS_ONLY.test(blob);
        if (src.familyOnly && !family) continue;
        for (const occ of occurrences(ev, Math.max(startOfToday, 0), until)) {
          if (occ.end < now - 3600000 && !ev.start.allDay) continue; // already over
          events.push({
            id: `${src.id}-${Buffer.from(`${title}|${occ.start}`).toString('base64url').slice(0, 20)}`,
            title,
            when: friendlyWhen(occ.start, occ.end, ev.start.allDay),
            start: new Date(occ.start).toISOString(),
            end: new Date(occ.end).toISOString(),
            allDay: ev.start.allDay,
            location: clean(ev.location) || src.name,
            town: src.town,
            county: src.county,
            lat: src.lat ?? null,
            lon: src.lon ?? null,
            description: description.slice(0, 1500),
            url: ev.url || src.page,
            family,
            free: FREE.test(blob) || !!src.usuallyFree,
            source: { id: src.id, name: src.name, kind: src.kind, type: src.type || "other", page: src.page },
            lastChecked: new Date(now).toISOString(),
          });
          count++;
        }
      }
    } catch (e) { errors++; }
  }
  report.push({ source: src.id, status: errors ? `ok, ${errors} of ${urls.length} feed(s) failed` : 'ok', events: count });
}

// Remove duplicates (same title at the same time), then sort by date.
const seen = new Set();
const unique = events.filter(e => { const k = `${e.title.toLowerCase()}|${e.start.slice(0, 16)}`; if (seen.has(k)) return false; seen.add(k); return true; })
  .sort((a, b) => a.start.localeCompare(b.start));

await fs.mkdir(OUT, { recursive: true });
await fs.writeFile(new URL('events.json', OUT), JSON.stringify({ generated: new Date(now).toISOString(), daysAhead: DAYS_AHEAD, count: unique.length, events: unique }, null, 1));
await fs.writeFile(new URL('report.json', OUT), JSON.stringify({ generated: new Date(now).toISOString(), report }, null, 2));

console.table(report);
console.log(`\nSaved ${unique.length} events to ${OUT.pathname}events.json`);
