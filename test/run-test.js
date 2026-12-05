// Self-test: builds sample calendar files with tricky formats, runs fetch-events.js on them, checks the results.
// Run:  node test/run-test.js
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const pad = n => String(n).padStart(2, '0');
const nyDate = (daysFromNow) => {
  const d = new Date(Date.now() + daysFromNow * 86400000);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}${p.month}${p.day}`;
};
const lib = [
  'BEGIN:VCALENDAR', 'VERSION:2.0',
  'BEGIN:VEVENT', 'UID:1', `DTSTART;TZID=America/New_York:${nyDate(2)}T160000`, `DTEND;TZID=America/New_York:${nyDate(2)}T170000`,
  'SUMMARY:LEGO Club', 'DESCRIPTION:Kids build\\, share and play. Free!', 'LOCATION:Garfield Public Library\\, 500 Midland Ave', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:2', `DTSTART;TZID=America/New_York:${nyDate(1)}T103000`, `DTEND;TZID=America/New_York:${nyDate(1)}T110000`,
  'RRULE:FREQ=WEEKLY;BYDAY=' + ['SU','MO','TU','WE','TH','FR','SA'][new Date(Date.now()+86400000).getDay()] + ';COUNT=4',
  `EXDATE;TZID=America/New_York:${nyDate(8)}T103000`,
  'SUMMARY:Toddler Story Time', 'DESCRIPTION:Songs and stories for ages 2-4 and their par', ' ents.', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:3', `DTSTART:${nyDate(3)}T230000Z`, 'SUMMARY:Book Club for Adults', 'DESCRIPTION:Adults only discussion', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:4', `DTSTART;TZID=America/New_York:${nyDate(4)}T140000`, 'SUMMARY:Family Movie Afternoon', 'STATUS:CANCELLED', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:5', `DTSTART;TZID=America/New_York:${nyDate(-5)}T140000`, 'SUMMARY:Old Kids Craft', 'END:VEVENT',
  'END:VCALENDAR'].join('\r\n');
const county = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:a', `DTSTART;VALUE=DATE:${nyDate(6)}`, `DTEND;VALUE=DATE:${nyDate(7)}`,
  'SUMMARY:Winter Festival', 'DESCRIPTION:Free admission. Fun for all ages.', 'URL:https://example.org/festival', 'END:VEVENT', 'END:VCALENDAR'].join('\n');

await fs.mkdir('test/tmp', { recursive: true });
await fs.writeFile('test/tmp/lib.ics', lib);
await fs.writeFile('test/tmp/county.ics', county);
const here = `file://${process.cwd()}/test/tmp/`;
await fs.writeFile('test/tmp/sources.json', JSON.stringify([
  { id: 'lib', name: 'Test Library', page: 'https://example.org/lib', urls: [here + 'lib.ics'], town: 'Garfield', county: 'Bergen', kind: 'official', usuallyFree: true, familyOnly: true },
  { id: 'county', name: 'Test County', page: 'https://example.org/county', urls: [here + 'county.ics'], town: 'Passaic County', county: 'Passaic', kind: 'official', usuallyFree: false, familyOnly: false },
  { id: 'nofeed', name: 'No Feed Town', page: 'https://example.org/town', urls: [] }]));

execFileSync('node', ['fetch-events.js'], { env: { ...process.env, SOURCES: 'test/tmp/sources.json', OUT: 'test/tmp/out' }, stdio: 'inherit' });
const out = JSON.parse(await fs.readFile('test/tmp/out/events.json', 'utf8'));
const titles = out.events.map(e => e.title);
const checks = [
  ['LEGO Club included', titles.includes('LEGO Club')],
  ['LEGO Club at 4:00 PM New York time', out.events.find(e => e.title === 'LEGO Club')?.when.includes('4:00 PM')],
  ['Escaped comma in location', out.events.find(e => e.title === 'LEGO Club')?.location === 'Garfield Public Library, 500 Midland Ave'],
  ['Story time repeats weekly, minus the skipped date (3 of 4)', titles.filter(t => t === 'Toddler Story Time').length === 3],
  ['Folded description line rejoined', out.events.find(e => e.title === 'Toddler Story Time')?.description.includes('parents.')],
  ['Adults-only book club left out', !titles.includes('Book Club for Adults')],
  ['Cancelled event left out', !titles.includes('Family Movie Afternoon')],
  ['Past event left out', !titles.includes('Old Kids Craft')],
  ['All-day festival included and marked Free', out.events.find(e => e.title === 'Winter Festival')?.free === true && out.events.find(e => e.title === 'Winter Festival')?.when.includes('All day')],
  ['Events sorted by date', out.events.every((e, i, a) => !i || a[i - 1].start <= e.start)],
];
let ok = true;
for (const [name, pass] of checks) { console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`); if (!pass) ok = false; }
console.log(ok ? '\nAll checks passed.' : '\nSome checks failed.');
process.exit(ok ? 0 : 1);
