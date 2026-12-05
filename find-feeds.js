// STEP A: finds the calendar feed links on each source's web page and saves them into sources.json.
// Run once:  node find-feeds.js
// Run again any time you add a new source.

import fs from 'node:fs/promises';

const UA = 'FamilyEventsBot/0.1 (family activity app; feed finder)';
const file = new URL('./sources.json', import.meta.url);
const sources = JSON.parse(await fs.readFile(file, 'utf8'));
const MAX_PER_SOURCE = 120; // BCCLS has one calendar per library, so allow many

async function get(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

for (const src of sources) {
  if (src.urls && src.urls.length) { console.log(`✓ ${src.id}: already has ${src.urls.length} feed(s), skipping`); continue; }
  if (!src.page) continue;
  console.log(`… looking for feeds on ${src.page}`);
  let html;
  try { html = await get(src.page); } catch (e) { console.log(`✗ ${src.id}: could not open the page (${e.message})`); continue; }

  const candidates = new Set();
  const host = new URL(src.page).host;

  // LibCal sites: every calendar has a number. It shows up as cid=123, cal[]=123 or cal%5B%5D=123.
  if (host.endsWith('libcal.com')) {
    const ids = new Set((src.libcalIds || []).map(String));
    for (const m of html.matchAll(/(?:cid=|cal%5B%5D=|cal\[\]=)(\d+)/g)) ids.add(m[1]);
    for (const id of ids) {
      candidates.add(`https://${host}/ical_subscribe.php?src=p&cid=${id}`);
      candidates.add(`https://${host}/ical_subscribe.php?cid=${id}`);
      candidates.add(`https://${host}/ical_subscribe.php?src=p&cid=${id}&cal=${id}`);
    }
  }
  // Any link that looks like a calendar feed.
  for (const m of html.matchAll(/(?:href|value|data-url)=["']([^"']+)["']/gi)) {
    const h = m[1].replace(/&amp;/g, '&');
    if (/\.ics(\?|$)|ical|icalendar|webcal:|ics_feed|iCalendar\.aspx/i.test(h)) {
      try { candidates.add(new URL(h.replace(/^webcal:/i, 'https:'), src.page).href); } catch {}
    }
  }
  // WordPress "The Events Calendar" sites publish a feed at ?ical=1
  if (/tribe-events|the-events-calendar|tribe_events/i.test(html)) candidates.add(new URL('?ical=1', src.page).href);

  const good = [];
  for (const u of [...candidates].slice(0, MAX_PER_SOURCE)) {
    try {
      const t = await get(u);
      if (t.includes('BEGIN:VCALENDAR')) good.push({ url: u, events: (t.match(/BEGIN:VEVENT/g) || []).length });
    } catch {}
  }
  const seenCounts = new Set();
  const keep = good.filter(g => g.events > 0).filter(g => { const k = g.url.replace(/[?&](src=p|cal=\d+)/g, ''); if (seenCounts.has(k)) return false; seenCounts.add(k); return true; });
  if (keep.length) {
    src.urls = keep.map(g => g.url);
    console.log(`✓ ${src.id}: found ${keep.length} feed(s) with ${keep.reduce((a, g) => a + g.events, 0)} events`);
  } else {
    console.log(`✗ ${src.id}: no working feed found (checked ${candidates.size} link(s)). This source will need the AI agent later.`);
    if (candidates.size) console.log('   tried: ' + [...candidates].slice(0, 3).join('\n          '));
  }
}

await fs.writeFile(file, JSON.stringify(sources, null, 2) + '\n');
console.log('\nSaved sources.json. Next: node fetch-events.js');
