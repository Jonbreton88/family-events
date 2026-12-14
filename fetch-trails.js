// fetch-trails.js
// Downloads New Jersey hiking trails from two free, public NJDEP map layers
// and saves them to docs/trails.json for the SalvAmor Walks tab.
// Run: node fetch-trails.js   (Node 22, no packages needed)

import fs from "node:fs";
import path from "node:path";

const LAYERS = [
  {
    source: "NJ State Parks",
    url: "https://mapsdep.nj.gov/arcgis/rest/services/Applications/DEP_Trails/MapServer/0/query",
    fields: "OBJECTID,PARK_NAME,TRAIL_NAME,TRL_DIFF,TRL_SRFACE,HIKING_TRL,MOTO_TRL,PARK_WEBSITE",
    read: (p) => ({
      name: p.TRAIL_NAME,
      park: p.PARK_NAME,
      difficulty: p.TRL_DIFF,
      surface: p.TRL_SRFACE,
      website: p.PARK_WEBSITE,
      hiking: p.HIKING_TRL,
      notForHiking: isYes(p.MOTO_TRL) && !isYes(p.HIKING_TRL),
      county: null,
    }),
  },
  {
    source: "NJ Statewide Trails",
    url: "https://mapsdep.nj.gov/arcgis/rest/services/Features/Land_lu/MapServer/121/query",
    fields:
      "OBJECTID,TRAIL_NAME_SEGMENT,TRAIL_NAME_LONG,PARK_NAME,PARK_WEBSITE,TRAIL_DIFFICULTY,SURFACE,HIKING,WATER_TRAIL,MOTORIZED_USE_ALLOWED,ADA_COMPLIANT,COUNTY",
    read: (p) => ({
      name: p.TRAIL_NAME_SEGMENT || p.TRAIL_NAME_LONG,
      park: p.PARK_NAME,
      difficulty: p.TRAIL_DIFFICULTY,
      surface: p.SURFACE,
      website: p.PARK_WEBSITE,
      hiking: p.HIKING,
      notForHiking:
        isYes(p.WATER_TRAIL) || (isYes(p.MOTORIZED_USE_ALLOWED) && !isYes(p.HIKING)) || isNo(p.HIKING),
      accessible: isYes(p.ADA_COMPLIANT),
      county: p.COUNTY,
    }),
  },
];

const PAGE_SIZE = 2000; // the server's maximum per request
const MIN_MILES = 0.3;
const OUT_FILE = path.join(import.meta.dirname, "docs", "trails.json");
const GARFIELD = { lat: 40.8815, lon: -74.1132 };

function isYes(v) {
  return typeof v === "string" && /^(y|yes|true)$/i.test(v.trim());
}
function isNo(v) {
  return typeof v === "string" && /^(n|no|false)$/i.test(v.trim());
}
function clean(v) {
  if (v == null) return null;
  const s = String(v).trim();
  return s && !/^(null|n\/a|na|unknown|none|-|0)$/i.test(s) ? s : null;
}
function cleanUrl(v) {
  const s = clean(v);
  if (!s) return null;
  return /^https?:\/\//i.test(s) ? s : "https://" + s.replace(/^\/+/, "");
}

// Distance in miles between two points
function miles(a, b) {
  const R = 3958.8;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// GeoJSON line or multi-line → list of lines, each a list of {lat, lon}
function linesOf(geometry) {
  if (!geometry) return [];
  const toPts = (coords) => coords.map(([lon, lat]) => ({ lat, lon }));
  if (geometry.type === "LineString") return [toPts(geometry.coordinates)];
  if (geometry.type === "MultiLineString") return geometry.coordinates.map(toPts);
  return [];
}
function lineMiles(pts) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += miles(pts[i - 1], pts[i]);
  return total;
}

async function getJson(url, tries = 3) {
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "SalvAmor family app (hello@salvamor.com)" } });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      if (data.error) throw new Error(JSON.stringify(data.error));
      return data;
    } catch (err) {
      if (i === tries) throw err;
      console.log(`  retrying (${err.message})...`);
      await new Promise((r) => setTimeout(r, 3000 * i));
    }
  }
}

async function downloadLayer(layer) {
  const base = new URLSearchParams({ where: "1=1", f: "json", returnCountOnly: "true" });
  const count = (await getJson(`${layer.url}?${base}`)).count;
  console.log(`${layer.source}: ${count} trail pieces on the server`);

  const features = [];
  let offset = 0;
  while (true) {
    const params = new URLSearchParams({
      where: "1=1",
      outFields: layer.fields,
      outSR: "4326",
      returnGeometry: "true",
      geometryPrecision: "5",
      maxAllowableOffset: "0.00005",
      orderByFields: "OBJECTID",
      resultOffset: String(offset),
      resultRecordCount: String(PAGE_SIZE),
      f: "geojson",
    });
    const page = await getJson(`${layer.url}?${params}`);
    const got = page.features || [];
    features.push(...got);
    console.log(`  downloaded ${features.length}`);
    const more = page.exceededTransferLimit || (page.properties && page.properties.exceededTransferLimit);
    if (!got.length || (!more && got.length < PAGE_SIZE)) break;
    offset += got.length;
    await new Promise((r) => setTimeout(r, 500)); // be polite to the state's server
  }
  return features;
}

function buildTrails(layer, features) {
  const groups = new Map();
  for (const f of features) {
    const info = layer.read(f.properties || {});
    const name = clean(info.name);
    if (!name || info.notForHiking) continue;
    const park = clean(info.park) || "";
    const key = (name + "|" + park).toLowerCase().replace(/[^a-z0-9|]/g, "");
    let g = groups.get(key);
    if (!g) {
      g = { key, name, park, source: layer.source, lengthMi: 0, longest: null, longestMi: 0,
            difficulty: null, surface: null, website: null, accessible: false, county: null };
      groups.set(key, g);
    }
    for (const line of linesOf(f.geometry)) {
      const len = lineMiles(line);
      g.lengthMi += len;
      if (len > g.longestMi && line.length) { g.longestMi = len; g.longest = line; }
    }
    g.difficulty = g.difficulty || clean(info.difficulty);
    g.surface = g.surface || clean(info.surface);
    g.website = g.website || cleanUrl(info.website);
    g.county = g.county || clean(info.county);
    g.accessible = g.accessible || !!info.accessible;
  }

  const trails = [];
  for (const g of groups.values()) {
    if (g.lengthMi < MIN_MILES || !g.longest) continue;
    const start = g.longest[0];
    trails.push({
      key: g.key,
      name: g.name,
      park: g.park || null,
      lengthMi: Math.round(g.lengthMi * 10) / 10,
      lat: Math.round(start.lat * 10000) / 10000,
      lon: Math.round(start.lon * 10000) / 10000,
      difficulty: g.difficulty,
      surface: g.surface,
      accessible: g.accessible || undefined,
      county: g.county,
      website: g.website,
      source: g.source,
    });
  }
  return trails;
}

async function main() {
  const byKey = new Map();
  const perSource = {};
  for (const layer of LAYERS) {
    let trails = [];
    try {
      trails = buildTrails(layer, await downloadLayer(layer));
    } catch (err) {
      console.log(`!! ${layer.source} failed: ${err.message}`);
    }
    let added = 0;
    for (const t of trails) {
      if (byKey.has(t.key)) continue; // state park version wins (it's downloaded first)
      byKey.set(t.key, t);
      added++;
    }
    perSource[layer.source] = added;
  }

  const trails = [...byKey.values()].map((t, i) => {
    const { key, ...rest } = t;
    return { id: "t" + (i + 1), ...rest };
  });

  if (!trails.length) {
    console.log("No trails downloaded. Keeping the old trails.json.");
    process.exit(0); // don't wipe good data or fail the events workflow
  }

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(
    OUT_FILE,
    JSON.stringify({ generated: new Date().toISOString(), count: trails.length, trails })
  );

  console.log("\nSaved docs/trails.json");
  for (const [src, n] of Object.entries(perSource)) console.log(`  ${src}: ${n} trails`);
  console.log(`  Total: ${trails.length}\n\n5 closest trails to Garfield, NJ:`);
  trails
    .map((t) => ({ ...t, away: miles(GARFIELD, t) }))
    .sort((a, b) => a.away - b.away)
    .slice(0, 5)
    .forEach((t) =>
      console.log(`  ${t.name} (${t.park || "no park listed"}) - ${t.lengthMi} mi long, ${t.away.toFixed(1)} mi away`)
    );
}

main().catch((err) => {
  console.log("Trails update failed: " + err.message);
  process.exit(0); // never break the daily events run
});
