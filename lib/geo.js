// Geocoding, driving path, and links to other map apps.
// Stops are always used in the order they appear on the permit; nothing is re-ordered or "optimized".

const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const OSRM = "https://router.project-osrm.org/route/v1/driving/";
const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastGeocode = 0;

/** "Name @ 42.09,-76.8" lets Dan pin a stop by hand. */
export function parseStopLine(line) {
  const m = line.match(/^(.*?)\s*@\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/);
  if (m) return { name: m[1].trim() || `${m[2]},${m[3]}`, lat: +m[2], lon: +m[3] };
  return { name: line.trim() };
}

function cacheGet(key) {
  try { return JSON.parse(localStorage.getItem("geo:" + key.toLowerCase())); } catch { return null; }
}
function cacheSet(key, v) {
  try { localStorage.setItem("geo:" + key.toLowerCase(), JSON.stringify(v)); } catch {}
}

export async function geocode(name, fetchImpl = fetch) {
  const hit = cacheGet(name);
  if (hit) return hit;
  const wait = lastGeocode + 1100 - Date.now(); // public Nominatim asks for <= 1 request/second
  if (wait > 0) await sleep(wait);
  lastGeocode = Date.now();
  const url = `${NOMINATIM}?format=jsonv2&limit=1&countrycodes=us,ca&q=${encodeURIComponent(name)}`;
  const res = await fetchImpl(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Place lookup failed (${res.status})`);
  const data = await res.json();
  if (!data.length) return null;
  const out = { lat: +data[0].lat, lon: +data[0].lon, label: data[0].display_name };
  cacheSet(name, out);
  return out;
}

/** Turn stop lines into points. Returns {points, failed}. */
export async function geocodeStops(lines, onProgress = () => {}, fetchImpl = fetch) {
  const points = [], failed = [];
  for (let i = 0; i < lines.length; i++) {
    const stop = parseStopLine(lines[i]);
    onProgress(`Finding ${stop.name} (${i + 1} of ${lines.length})`);
    if (stop.lat != null) { points.push(stop); continue; }
    try {
      const g = await geocode(stop.name, fetchImpl);
      if (g) points.push({ name: stop.name, lat: g.lat, lon: g.lon }); else failed.push(stop.name);
    } catch (e) { failed.push(stop.name); }
  }
  return { points, failed };
}

/** One OSRM call through every point in order. Falls back to straight lines. */
export async function drivingLine(points, fetchImpl = fetch) {
  if (points.length < 2) return { line: points.map(p => [p.lat, p.lon]), straight: true, miles: 0 };
  const coords = points.map(p => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(";");
  try {
    const res = await fetchImpl(`${OSRM}${coords}?overview=full&geometries=geojson&continue_straight=true`);
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    const r = data.routes && data.routes[0];
    if (!r) throw new Error("no route");
    const line = r.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
    return { line: thin(line, 3000), straight: false, miles: Math.round(r.distance / 1609.344) };
  } catch {
    return { line: points.map(p => [p.lat, p.lon]), straight: true, miles: 0 };
  }
}

function thin(line, max) {
  if (line.length <= max) return line;
  const step = Math.ceil(line.length / max);
  const out = line.filter((_, i) => i % step === 0);
  if (out[out.length - 1] !== line[line.length - 1]) out.push(line[line.length - 1]);
  return out;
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
