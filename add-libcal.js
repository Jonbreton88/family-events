// Finds every library calendar on a LibCal site and adds each one to sources.json.
// Run:  node add-libcal.js bccls.libcal.com
// Works for any LibCal site, for example:  node add-libcal.js cliftonpl.libcal.com
// Safe to run again: calendars already in sources.json are skipped.

import fs from 'node:fs/promises';

const host = (process.argv[2] || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
if (!host.endsWith('libcal.com')) {
  console.log('Tell me which LibCal site to read, for example:\n  node add-libcal.js bccls.libcal.com');
  process.exit(1);
}

const UA = 'FamilyEventsBot/0.1 (family activity app; calendar finder)';
const file = process.env.SOURCES ? new URL(process.env.SOURCES, `file://${process.cwd()}/`) : new URL('./sources.json', import.meta.url);
const sources = JSON.parse(await fs.readFile(file, 'utf8'));
const SKIP = /committee|staff|board|meeting room|private|test|internal/i;
const wait = ms => new Promise(r => setTimeout(r, ms));

// 1. Read the site's upcoming events list, page by page, and note every calendar number + name.
const calendars = new Map();
const perpage = 48;
let page = 1, total = Infinity;
while ((page - 1) * perpage < total && page <= 60) {
  const url = `https://${host}/ajax/calendar/list?c=-1&date=0000-00-00&perpage=${perpage}&page=${page}&audience=&cats=&camps=&inc=0`;
  let data;
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    data = await r.json();
  } catch (e) {
    console.log(`✗ Could not read page ${page} of ${host} (${e.message}).`);
    break;
  }
  total = Number(data.total_results) || 0;
  for (const ev of data.results || []) {
    if (ev.calendar_id && ev.calendar && !calendars.has(String(ev.calendar_id))) {
      calendars.set(String(ev.calendar_id), String(ev.calendar).trim());
    }
  }
  process.stdout.write(`\r… read ${Math.min(page * perpage, total)} of ${total} events, found ${calendars.size} calendars`);
  page++;
  await wait(700); // be polite to the library's website
}
console.log('');

if (!calendars.size) {
  console.log('No calendars found. Paste this output to Claude.');
  process.exit(1);
}

// 2. Turn a library name into its town, e.g. "Hackensack's Johnson Public Library" -> "Hackensack".
function townFrom(name) {
  const paren = name.match(/\(([^)]+)\)/);
  if (paren) return paren[1].trim();
  return name
    .split(/'s |\s-\s|,| Public| Free| Memorial| Municipal| Veterans| Branch| Hilton| Library/)[0]
    .trim();
}
const slug = s => s.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// 3. Add each new calendar to sources.json.
const already = new Set(
  sources.flatMap(s => (s.urls || []).map(u => (u.match(/cid=(\d+)/) || [])[1]).filter(Boolean)
    .map(id => `${new URL(s.urls[0]).host}#${id}`))
);
const usedIds = new Set(sources.map(s => s.id));
let added = 0, skipped = 0;
for (const [cid, name] of [...calendars].sort((a, b) => a[1].localeCompare(b[1]))) {
  if (SKIP.test(name)) { console.log(`  – skipped "${name}" (not a public events calendar)`); continue; }
  if (already.has(`${host}#${cid}`)) { skipped++; continue; }
  let id = `${slug(townFrom(name))}-library`;
  if (usedIds.has(id)) id = `${slug(name)}-${cid}`;
  usedIds.add(id);
  sources.push({
    id,
    name,
    page: `https://${host}/calendar?cid=${cid}`,
    libcalIds: [Number(cid)],
    urls: [`https://${host}/ical_subscribe.php?src=p&cid=${cid}`],
    town: townFrom(name),
    county: '',
    type: 'library',
    kind: 'official',
    usuallyFree: true,
    familyOnly: true
  });
  added++;
  console.log(`  + ${name}  (calendar ${cid})`);
}

await fs.writeFile(file, JSON.stringify(sources, null, 2) + '\n');
console.log(`\nAdded ${added} new library calendar(s). ${skipped} were already in sources.json.`);
console.log(`sources.json now has ${sources.length} sources. Next: node fetch-events.js`);
