// A small, dependency-free reader for calendar feeds (.ics / iCalendar files).
// It understands normal events, all-day events, time zones, and simple repeating events.

const DEFAULT_TZ = 'America/New_York';

// How far a time zone is from UTC (in minutes) at a given moment.
function tzOffsetMinutes(utcMs, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return (asUtc - utcMs) / 60000;
}

// Turn a wall-clock time in a time zone into a real moment (UTC milliseconds).
function zonedToUtc(y, mo, d, h, mi, s, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let utc = guess - tzOffsetMinutes(guess, tz) * 60000;
  utc = guess - tzOffsetMinutes(utc, tz) * 60000; // second pass fixes daylight-saving edges
  return utc;
}

function parseDate(value, params, fallbackTz) {
  const v = value.trim();
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) { const t = Date.parse(v); return isNaN(t) ? null : { ms: t, allDay: false }; }
  const [, y, mo, d, h, mi, s, z] = m;
  if (h === undefined || params.VALUE === 'DATE') {
    return { ms: zonedToUtc(+y, +mo, +d, 0, 0, 0, fallbackTz), allDay: true };
  }
  if (z) return { ms: Date.UTC(+y, +mo - 1, +d, +h, +mi, +(s || 0)), allDay: false };
  const tz = params.TZID ? params.TZID.replace(/^"|"$/g, '') : fallbackTz;
  let zone = tz;
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { zone = fallbackTz; }
  return { ms: zonedToUtc(+y, +mo, +d, +h, +mi, +(s || 0), zone), allDay: false };
}

function unescapeText(s) {
  return s.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
}

export function parseICS(text, fallbackTz = DEFAULT_TZ) {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const events = [];
  let ev = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { ev = { exdates: [] }; continue; }
    if (line === 'END:VEVENT') { if (ev) events.push(ev); ev = null; continue; }
    if (!ev) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const left = line.slice(0, colon), value = line.slice(colon + 1);
    const [rawName, ...rawParams] = left.split(';');
    const name = rawName.toUpperCase();
    const params = {};
    for (const p of rawParams) { const i = p.indexOf('='); if (i > 0) params[p.slice(0, i).toUpperCase()] = p.slice(i + 1); }
    switch (name) {
      case 'SUMMARY': ev.title = unescapeText(value); break;
      case 'DESCRIPTION': ev.description = unescapeText(value); break;
      case 'LOCATION': ev.location = unescapeText(value); break;
      case 'URL': ev.url = value.trim(); break;
      case 'UID': ev.uid = value.trim(); break;
      case 'CATEGORIES': ev.categories = unescapeText(value); break;
      case 'STATUS': ev.status = value.trim().toUpperCase(); break;
      case 'DTSTART': ev.start = parseDate(value, params, fallbackTz); break;
      case 'DTEND': ev.end = parseDate(value, params, fallbackTz); break;
      case 'RRULE': ev.rrule = Object.fromEntries(value.split(';').map(kv => kv.split('='))); break;
      case 'EXDATE': for (const v of value.split(',')) { const d = parseDate(v, params, fallbackTz); if (d) ev.exdates.push(d.ms); } break;
    }
  }
  return events;
}

const DAY = 86400000;
const BYDAY = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

// Every time an event happens between `from` and `to` (milliseconds), including simple repeats.
export function occurrences(ev, from, to, tz = DEFAULT_TZ) {
  if (!ev.start) return [];
  const startMs = ev.start.ms;
  const dur = ev.end ? Math.max(0, ev.end.ms - startMs) : 0;
  const out = [];
  const add = ms => { if (ms + dur >= from && ms <= to && !ev.exdates.some(x => Math.abs(x - ms) < 60000)) out.push({ start: ms, end: ms + dur }); };
  const r = ev.rrule;
  if (!r || !['DAILY', 'WEEKLY'].includes(r.FREQ)) { add(startMs); return out; }
  const interval = Math.max(1, +(r.INTERVAL || 1));
  const count = r.COUNT ? +r.COUNT : Infinity;
  const until = r.UNTIL ? parseDate(r.UNTIL, {}, tz).ms : Infinity;
  const days = r.FREQ === 'WEEKLY' && r.BYDAY
    ? r.BYDAY.split(',').map(x => BYDAY[x.slice(-2)]).filter(x => x !== undefined)
    : null;
  let made = 0;
  for (let i = 0; i < 1500 && made < count; i++) {
    // Step one calendar day at a time in local time, so daylight saving doesn't shift the hour.
    const local = new Date(startMs + tzOffsetMinutes(startMs, tz) * 60000);
    const dayLocal = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + i,
      local.getUTCHours(), local.getUTCMinutes(), local.getUTCSeconds()));
    const ms = zonedToUtc(dayLocal.getUTCFullYear(), dayLocal.getUTCMonth() + 1, dayLocal.getUTCDate(),
      dayLocal.getUTCHours(), dayLocal.getUTCMinutes(), dayLocal.getUTCSeconds(), tz);
    if (ms > until || ms > to) break;
    let hit;
    if (r.FREQ === 'DAILY') hit = i % interval === 0;
    else {
      const week = Math.floor(i / 7);
      const dow = dayLocal.getUTCDay();
      hit = week % interval === 0 && (days ? days.includes(dow) : i % 7 === 0);
    }
    if (!hit) continue;
    made++;
    add(ms);
  }
  return out;
}

// "Sat, Dec 5 · 10:00 AM" in New York time
export function friendlyWhen(startMs, endMs, allDay, tz = DEFAULT_TZ) {
  const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' }).format(startMs);
  if (allDay) return `${day} · All day`;
  const t = ms => new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(ms);
  return endMs > startMs ? `${day} · ${t(startMs)}–${t(endMs)}` : `${day} · ${t(startMs)}`;
}
