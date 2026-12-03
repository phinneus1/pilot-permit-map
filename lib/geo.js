// Geocoding, driving path, and links to other map apps.
// Stops are always used in the order they appear on the permit; nothing is re-ordered or "optimized".
//
// Services (all free, no key, all send Access-Control-Allow-Origin: * so they work from a web page; checked Dec 2026):
//   Nominatim (OSM)       ≤ 1 request/second, identify the app, cache results  https://operations.osmfoundation.org/policies/nominatim/
//   Photon (komoot)       fallback geocoder, fair use
//   US Census geocoder    fallback for street addresses; no CORS, so it is called with JSONP
//   OSRM demo + FOSSGIS   driving path; demo servers are for light use, so long routes are sent in chunks

import { placeFromPermitField } from "./parser.js";

const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const PHOTON = "https://photon.komoot.io/api/";
const CENSUS = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress";
export const ROUTERS = [
  "https://router.project-osrm.org/route/v1/driving/",
  "https://routing.openstreetmap.de/routed-car/route/v1/driving/"
];
const CHUNK = 25; // coordinates per routing request (URL length and demo-server fairness)

const realSleep = ms => new Promise(r => setTimeout(r, ms));
let lastNominatim = 0;

/** "Name @ 42.09,-76.8" lets Dan pin a stop by hand. */
export function parseStopLine(line) {
  const m = line.match(/^(.*?)\s*@\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/);
  if (m) return { name: m[1].trim() || `${m[2]},${m[3]}`, lat: +m[2], lon: +m[3] };
  return { name: line.trim() };
}

function cacheGet(key) { try { return JSON.parse(localStorage.getItem("geo2:" + key.toLowerCase())); } catch { return null; } }
function cacheSet(key, v) { try { localStorage.setItem("geo2:" + key.toLowerCase(), JSON.stringify(v)); } catch {} }

/** Human reason for a failed request, shown on screen. */
export function describeError(e) {
  if (!e) return "unknown problem";
  if (e.reason) return e.reason;
  if (e.name === "AbortError") return "the service took too long to answer";
  if (e instanceof TypeError) return "couldn't reach the service (offline, blocked, or Safari content blocker)";
  return String(e.message || e);
}

async function fetchJson(url, { fetchImpl = fetch, timeout = 12000, retries = 2, sleep = realSleep, headers } = {}) {
  let last;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeout) : null;
    try {
      const res = await fetchImpl(url, { headers, signal: ctl?.signal });
      if (res.ok) return await res.json();
      const reason = res.status === 429 ? "rate limited (HTTP 429), too many requests"
        : res.status === 403 ? "refused by the service (HTTP 403)"
        : `service error (HTTP ${res.status})`;
      last = Object.assign(new Error(reason), { reason, status: res.status });
      if (res.status !== 429 && res.status < 500) throw last; // 4xx other than 429: retrying won't help
    } catch (e) {
      last = e;
      if (e.status && e.status < 500 && e.status !== 429) throw e;
    } finally { if (timer) clearTimeout(timer); }
    if (attempt < retries) await sleep(1200 * (attempt + 1) ** 2);
  }
  throw last;
}

// ---- query variants: a permit "address" is often not what a geocoder wants ----
const STATE_RE = /\b(NY|PA|MA|CT|VT|NH|NJ|OH|ME|MD|WV|VA|DE|RI|MI|IN|IL|KY|TN|NC|SC|GA|FL|WI|MN|IA|MO)\b/;
const ROAD_START = /^(?:I|US|NY|PA|MA|CT|VT|NH|NJ|OH|ME|SR|CR)[-\s]?\d{1,3}[A-Z]?\b/i;

export function queryVariants(name, state = "") {
  const out = [];
  const add = q => { q = q.replace(/\s+/g, " ").replace(/^[\s,;]+|[\s,;]+$/g, ""); if (q.length >= 3 && !out.includes(q)) out.push(q); };
  let n = String(name).replace(/\bUnited States\b/gi, "").replace(/[\[\]]/g, "").replace(/\s*\n\s*/g, ", ").replace(/,\s*,/g, ",").replace(/^[\s,;]+|[\s,;]+$/g, "");
  const spec = placeFromPermitField(n, state);
  if (spec.approx) {                                  // "…, 0.6mi S of Scotia"  /  "I-86;PA;North East"
    add(spec.query);
    return out;
  }
  const hasState = STATE_RE.test(n);
  const withState = hasState || !state ? n : `${n}, ${state}`;
  add(withState);
  // street address with a ZIP: also try "street, city ST" and "city ST ZIP"
  const m = n.match(/^(.*?),\s*([A-Za-z .'-]+?),?\s+([A-Z]{2})\s+(\d{5})(?:-\d{4})?\s*$/);
  if (m) { add(`${m[1]}, ${m[2]}, ${m[3]}`); add(`${m[2]}, ${m[3]} ${m[4]}`); add(`${m[2]}, ${m[3]}`); }
  // "I-90 E, Albany NY 12205": a highway alone geocodes to the wrong state, keep the place
  if (ROAD_START.test(n) && n.includes(",")) {
    const place = n.split(",").slice(1).join(",").trim();
    add(place);
    const mm = place.match(/^(.*?)\s+([A-Z]{2})\s+\d{5}/); if (mm) add(`${mm[1]}, ${mm[2]}`);
  }
  return out;
}

const looksLikeStreet = q => /^\d+[A-Za-z]?\s+\S+/.test(q);

async function nominatim(q, o) {
  const wait = lastNominatim + 1100 - Date.now(); // public Nominatim: at most 1 request per second
  if (wait > 0) await (o.sleep || realSleep)(wait);
  lastNominatim = Date.now();
  const url = `${NOMINATIM}?format=jsonv2&limit=1&countrycodes=us,ca&addressdetails=0&q=${encodeURIComponent(q)}`;
  const data = await fetchJson(url, { ...o, headers: { Accept: "application/json" } });
  return data.length ? { lat: +data[0].lat, lon: +data[0].lon, label: data[0].display_name, via: "OpenStreetMap" } : null;
}
async function photon(q, o) {
  const url = `${PHOTON}?limit=1&lang=en&bbox=-80.5,40.4,-66.8,45.2&q=${encodeURIComponent(q)}`;
  const data = await fetchJson(url, o);
  const f = data.features && data.features[0];
  if (!f) return null;
  const [lon, lat] = f.geometry.coordinates;
  const p = f.properties || {};
  return { lat, lon, label: [p.name, p.street, p.city, p.state].filter(Boolean).join(", "), via: "Photon" };
}
function censusJsonp(q) {
  return new Promise((resolve, reject) => {
    if (typeof document === "undefined") return reject(Object.assign(new Error("no JSONP outside a browser"), { reason: "no JSONP here" }));
    const cb = "cb" + Math.random().toString(36).slice(2);
    const s = document.createElement("script");
    const done = () => { delete window[cb]; s.remove(); clearTimeout(t); };
    const t = setTimeout(() => { done(); reject(Object.assign(new Error("timeout"), { reason: "the Census geocoder took too long" })); }, 12000);
    window[cb] = d => {
      done();
      const m = d?.result?.addressMatches?.[0];
      resolve(m ? { lat: m.coordinates.y, lon: m.coordinates.x, label: m.matchedAddress, via: "US Census" } : null);
    };
    s.onerror = () => { done(); reject(Object.assign(new Error("blocked"), { reason: "couldn't reach the Census geocoder" })); };
    s.src = `${CENSUS}?address=${encodeURIComponent(q)}&benchmark=Public_AR_Current&format=jsonp&callback=${cb}`;
    document.head.appendChild(s);
  });
}

/** Try each query variant on each service until one answers. Returns {hit, reasons[]}. */
export async function geocode(name, opts = {}) {
  const variants = queryVariants(name, opts.state);
  const reasons = [];
  const hitCache = cacheGet(variants.join("|"));
  if (hitCache) return { hit: hitCache, reasons };
  let anyAnswer = false;
  const attempt = async (label, fn, q) => {
    try { const r = await fn(q); if (r) return r; anyAnswer = true; }
    catch (e) { reasons.push(`${label}: ${describeError(e)}`); }
    return null;
  };
  for (let i = 0; i < variants.length; i++) {
    const q = variants[i];
    let r = await attempt("OpenStreetMap", q2 => nominatim(q2, opts), q);
    if (!r) r = await attempt("Photon", q2 => photon(q2, opts), q);
    if (!r && looksLikeStreet(q) && /\b[A-Z]{2}\b/.test(q)) r = await attempt("US Census", censusJsonp, q);
    if (r) {
      r.approx = i > 0 || placeFromPermitField(String(name), opts.state).approx;
      r.query = q;
      cacheSet(variants.join("|"), r);
      return { hit: r, reasons: [] };
    }
  }
  if (anyAnswer && !reasons.length) reasons.push("no map match for that text");
  else if (anyAnswer) reasons.unshift("no map match for that text");
  return { hit: null, reasons };
}

/** Turn stop lines into points. Returns {points, failed:[{name, reason}], notes:[]}. */
export async function geocodeStops(lines, onProgress = () => {}, opts = {}) {
  const points = [], failed = [], notes = [];
  for (let i = 0; i < lines.length; i++) {
    const stop = parseStopLine(lines[i]);
    onProgress(`Finding ${stop.name} (${i + 1} of ${lines.length})`);
    if (stop.lat != null) { points.push({ name: stop.name, lat: stop.lat, lon: stop.lon, pinned: true }); continue; }
    const { hit, reasons } = await geocode(stop.name, opts);
    if (hit) {
      points.push({ name: stop.name, lat: hit.lat, lon: hit.lon, approx: !!hit.approx, via: hit.via, found: hit.label });
      if (hit.approx) notes.push(`"${stop.name}" isn't an exact address, so it was placed at "${hit.query}".`);
    } else failed.push({ name: stop.name, reason: reasons.join("; ") || "no map match for that text" });
  }
  return { points, failed, notes };
}

// ---- driving path ----
function routeUrl(base, pts) {
  return `${base}${pts.map(p => `${(+p.lon).toFixed(6)},${(+p.lat).toFixed(6)}`).join(";")}?overview=full&geometries=geojson&continue_straight=true`;
}
async function routeChunk(pts, o) {
  const errors = [];
  for (const base of ROUTERS) {
    try {
      const data = await fetchJson(routeUrl(base, pts), { ...o, retries: 1 });
      if (data.code === "Ok" && data.routes?.[0]) {
        const r = data.routes[0];
        return { line: r.geometry.coordinates.map(([lon, lat]) => [lat, lon]), meters: r.distance, errors };
      }
      errors.push(`${new URL(base).host}: ${data.code || "no route"}${data.message ? " (" + data.message + ")" : ""}`);
    } catch (e) { errors.push(`${new URL(base).host}: ${describeError(e)}`); }
  }
  return { line: null, errors };
}

/** Route through every point in order, in chunks. A chunk (or leg) that can't be routed becomes a straight line,
 *  so there is always a line and the export always works. */
export async function drivingLine(points, onProgress = () => {}, opts = {}) {
  const pts = points.filter((p, i) => i === 0 || p.lat !== points[i - 1].lat || p.lon !== points[i - 1].lon);
  if (pts.length < 2) return { line: pts.map(p => [p.lat, p.lon]), straight: true, miles: 0, errors: pts.length ? ["Only one stop could be placed on the map."] : [] };
  const line = []; const errors = []; let meters = 0; let straightLegs = 0;
  const push = seg => { for (const c of seg) { const l = line[line.length - 1]; if (!l || l[0] !== c[0] || l[1] !== c[1]) line.push(c); } };
  for (let i = 0; i < pts.length - 1; i += CHUNK - 1) {
    const chunk = pts.slice(i, Math.min(i + CHUNK, pts.length));
    if (chunk.length < 2) break;
    onProgress(`Drawing the driving path (${Math.min(i + chunk.length, pts.length)} of ${pts.length} stops)…`);
    let r = await routeChunk(chunk, opts);
    errors.push(...r.errors);
    if (r.line) { push(r.line); meters += r.meters; continue; }
    // the whole chunk failed: try leg by leg so one bad stop doesn't lose the rest
    for (let j = 0; j < chunk.length - 1; j++) {
      const leg = await routeChunk([chunk[j], chunk[j + 1]], opts);
      if (leg.line) { push(leg.line); meters += leg.meters; }
      else { push([[chunk[j].lat, chunk[j].lon], [chunk[j + 1].lat, chunk[j + 1].lon]]); straightLegs++; errors.push(`Straight line used between "${chunk[j].name}" and "${chunk[j + 1].name}".`); }
    }
  }
  return { line, straight: straightLegs > 0, straightLegs, miles: Math.round(meters / 1609.344), errors: [...new Set(errors)] };
}

// ---- links to other apps (ordered, no optimizing) ----
const ll = p => `${+p.lat.toFixed(6)},${+p.lon.toFixed(6)}`;

/** Google Maps allows about 9 in-between stops; if there are more we keep evenly spaced ones and say so. */
export function googleMapsUrl(points, maxMid = 9) {
  if (points.length < 2) return null;
  let mid = points.slice(1, -1), dropped = 0;
  if (mid.length > maxMid) {
    const keep = [];
    for (let i = 0; i < maxMid; i++) keep.push(mid[Math.round(i * (mid.length - 1) / (maxMid - 1))]);
    dropped = mid.length - maxMid; mid = keep;
  }
  const q = new URLSearchParams({ api: "1", origin: ll(points[0]), destination: ll(points[points.length - 1]), travelmode: "driving" });
  let url = "https://www.google.com/maps/dir/?" + q.toString();
  if (mid.length) url += "&waypoints=" + encodeURIComponent(mid.map(ll).join("|"));
  return { url, dropped };
}

export function appleMapsUrl(points) {
  if (points.length < 2) return null;
  const rest = points.slice(1).map(ll).join("+to:");
  return { url: `https://maps.apple.com/?saddr=${ll(points[0])}&daddr=${rest}&dirflg=d`, dropped: 0 };
}

export function inRouteUrl(points) {
  if (!points.length) return null;
  const enc = s => encodeURIComponent((s || "Stop").replace(/[/&?#]/g, " "));
  return { url: "inroute://coordinates?" + points.map(p => `loc=${enc(p.name)}/${+p.lat.toFixed(6)}/${+p.lon.toFixed(6)}`).join("&"), dropped: 0 };
}
