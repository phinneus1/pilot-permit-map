// Route files for inRoute (and other navigation apps).
//
// Official docs list GPX, KML and XLSX imports:
//   https://inroute.com/faq/can-i-import-from-files-or-other-apps/
// inRoute's documented export is also GPX (route + track):
//   https://inroute.com/faq/how-can-i-navigate-routes/
//
// A file Dan saved from inRoute 8.8.2 on his iPad (kept private, not in this repo) is
// GPX 1.1 with the .inr extension, creator="inRoute-v8.8.2", and
// xmlns:trp="http://www.garmin.com/xmlschemas/TripExtensions/v1".
// Structure: <wpt> per place, one <rte> of <rtept> each with
// <extensions><trp:ViaPoint/></extensions>, then a <trk> of the driving line.
// That .inr layout is not described on inRoute's site; this exporter follows
// that saved file. Free inRoute allows 8 places per import; Pro has no GPX/KML limit.

const GPX_NS = "http://www.topografix.com/GPX/1/1";
const TRP_NS = "http://www.garmin.com/xmlschemas/TripExtensions/v1";
const TZ = "America/New_York";

const x = s => String(s ?? "").replace(/[<>&"']/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));
const c6 = n => (+n).toFixed(6);

export function exportName(p, ext) {
  const base = [p.origin && p.destination ? `${p.origin} to ${p.destination}` : (p.fileName || "Permit route"), p.permitNumber]
    .filter(Boolean).join(" - ").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 90);
  return `${base}.${ext}`;
}

export function routeTitle(p) {
  return (p.origin && p.destination) ? `${p.origin} to ${p.destination}` : (p.fileName || "Permit route");
}

function describe(p) {
  return [p.permitNumber && `Permit ${p.permitNumber}`, p.issuingState,
    p.effectiveDate && `${p.effectiveDate} to ${p.expirationDate || "?"}`,
    "Stops in permit order. Not a truck-legal route; follow the permit."].filter(Boolean).join(". ");
}

/** Text node: CDATA when there are XML-special or non-ASCII characters (as inRoute does for en-dashes). */
function xmlText(s) {
  const t = String(s ?? "");
  if (t.includes("]]>") ) return x(t);
  if (/[<>&]|[^\t\n\r\x20-\x7E]/.test(t)) return `<![CDATA[${t}]]>`;
  return x(t);
}

function placeFields(pt, indent) {
  const t = "\t".repeat(indent);
  const name = pt.name || "Stop";
  const src = pt.src || name;
  let out = `${t}<name>${xmlText(name)}</name>\r\n`;
  if (pt.cmt) out += `${t}<cmt>${xmlText(pt.cmt)}</cmt>\r\n`;
  if (src) out += `${t}<src>${xmlText(src)}</src>\r\n`;
  if (pt.link) out += `${t}<link href="${x(pt.link)}">\r\n${t}</link>\r\n`;
  // Fresh permit stops have no sat flag → write 1, like most of inRoute's route points.
  // Parsed points keep their original: Love's (a POI) had no <sat>; pin-only stops neither.
  const sat = pt.sat === undefined ? "1" : pt.sat;
  if (sat) out += `${t}<sat>${x(sat)}</sat>\r\n`;
  return out;
}

export function toInr(p, points = p.points || [], line = p.line) {
  const title = routeTitle(p);
  const wpts = points.map(pt =>
    `\t<wpt lat="${c6(pt.lat)}" lon="${c6(pt.lon)}">\r\n${placeFields(pt, 2)}\t</wpt>`
  ).join("\r\n");
  const rtepts = points.map(pt =>
    `\t\t<rtept lat="${c6(pt.lat)}" lon="${c6(pt.lon)}">\r\n${placeFields(pt, 3)}\t\t\t<extensions>\r\n\t\t\t\t<trp:ViaPoint/>\r\n\t\t\t</extensions>\r\n\t\t</rtept>`
  ).join("\r\n");
  const path = (line && line.length) ? line : points.map(pt => [pt.lat, pt.lon]);
  const trkpts = path.map(pt => {
    const lat = Array.isArray(pt) ? pt[0] : pt.lat;
    const lon = Array.isArray(pt) ? pt[1] : pt.lon;
    return `\t\t\t<trkpt lat="${c6(lat)}" lon="${c6(lon)}">\r\n\t\t\t</trkpt>`;
  }).join("\r\n");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx xmlns="${GPX_NS}" xmlns:trp="${TRP_NS}" version="1.1" creator="Pilot Permit">`,
    wpts,
    `\t<rte>`,
    `\t\t<name>${xmlText("Rte-" + title)}</name>`,
    `\t\t<desc>Now</desc>`,
    `\t\t<link href="">`,
    `\t\t</link>`,
    `\t\t<link href="">`,
    `\t\t\t<text>${TZ}</text>`,
    `\t\t</link>`,
    `\t\t<number>0</number>`,
    `\t\t<type>0</type>`,
    rtepts,
    `\t</rte>`,
    `\t<trk>`,
    `\t\t<name>${xmlText("Trk-" + title)}</name>`,
    `\t\t<trkseg>`,
    trkpts,
    `\t\t</trkseg>`,
    `\t</trk>`,
    `</gpx>`,
    ``
  ].join("\r\n");
}

export function toGpx(p, points = p.points || []) {
  const title = routeTitle(p);
  const rte = points.map(pt => `    <rtept lat="${c6(pt.lat)}" lon="${c6(pt.lon)}">\n      <name>${x(pt.name)}</name>\n    </rtept>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Pilot Permit" xmlns="${GPX_NS}">
  <metadata>
    <name>${x(title)}</name>
    <desc>${x(describe(p))}</desc>
  </metadata>
  <rte>
    <name>${x(title)}</name>
    <desc>${x(describe(p))}</desc>
${rte}
  </rte>
</gpx>
`;
}

export function toKml(p, points = p.points || []) {
  const title = routeTitle(p);
  const marks = points.map((pt, i) => `    <Placemark>\n      <name>${x(pt.name)}</name>\n      <description>Stop ${i + 1} of ${points.length}</description>\n      <Point>\n        <coordinates>${c6(pt.lon)},${c6(pt.lat)},0</coordinates>\n      </Point>\n    </Placemark>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${x(title)}</name>
    <description>${x(describe(p))}</description>
${marks}
  </Document>
</kml>
`;
}

// ---- parse a GPX / .inr file (for tests and round-trip checks) ----
function decodeEntities(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, "&");
}
function childText(block, tag) {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  if (!m) return null;
  const inner = m[1];
  const cdata = inner.match(/^[\s]*<!\[CDATA\[([\s\S]*?)\]\]>[\s]*$/);
  return cdata ? cdata[1] : decodeEntities(inner);
}

function parsePlace(lat, lon, inner) {
  const link = inner.match(/<link href="([^"]*)">/);
  return {
    lat: +lat, lon: +lon,
    name: childText(inner, "name") || "",
    src: childText(inner, "src"),
    cmt: childText(inner, "cmt"),
    sat: childText(inner, "sat"),
    link: link ? decodeEntities(link[1]) : null,
    hasViaPoint: /<trp:ViaPoint\s*\/>/.test(inner)
  };
}

/** Parse a .inr / GPX 1.1 file like the one inRoute saves. */
export function parseInr(xml) {
  const head = xml.match(/<gpx\b([^>]*)>/);
  const attrs = head ? head[1] : "";
  const attr = name => (attrs.match(new RegExp(`\\b${name}="([^"]*)"`)) || [])[1] || "";
  const wpts = [...xml.matchAll(/<wpt lat="([^"]+)" lon="([^"]+)">([\s\S]*?)<\/wpt>/g)]
    .map(m => parsePlace(m[1], m[2], m[3]));
  const rteBlock = (xml.match(/<rte>([\s\S]*?)<\/rte>/) || [])[1] || "";
  const rteHead = rteBlock.split(/<rtept\b/)[0];
  const rtepts = [...rteBlock.matchAll(/<rtept lat="([^"]+)" lon="([^"]+)">([\s\S]*?)<\/rtept>/g)]
    .map(m => parsePlace(m[1], m[2], m[3]));
  const trkBlock = (xml.match(/<trk>([\s\S]*?)<\/trk>/) || [])[1] || "";
  const trkHead = trkBlock.split(/<trkseg\b/)[0];
  const trkpts = [...trkBlock.matchAll(/<trkpt lat="([^"]+)" lon="([^"]+)"\s*>([\s\S]*?)<\/trkpt>/g)]
    .map(m => ({ lat: +m[1], lon: +m[2] }));
  return {
    version: attr("version"),
    creator: attr("creator"),
    xmlns: attr("xmlns"),
    trp: (attrs.match(/xmlns:trp="([^"]*)"/) || [])[1] || "",
    wpts,
    rte: { name: childText(rteHead, "name"), desc: childText(rteHead, "desc"), points: rtepts },
    trk: { name: childText(trkHead, "name"), points: trkpts }
  };
}

export const MIME = {
  gpx: "application/gpx+xml",
  kml: "application/vnd.google-earth.kml+xml",
  // Content is GPX; the .inr name is what inRoute's Files type ("Custom inRoute File") uses.
  // If iPad Safari ever renames the share to .gpx, the file still imports — see README.
  inr: "application/gpx+xml"
};

export function makeFile(p, kind) {
  const text = kind === "kml" ? toKml(p) : kind === "inr" ? toInr(p) : toGpx(p);
  return new File([text], exportName(p, kind), { type: MIME[kind] || MIME.gpx });
}

/** iPad: opens the share sheet so "inRoute" can be picked directly. Falls back to a normal download. */
export async function shareOrDownload(p, kind = "inr") {
  const file = makeFile(p, kind);
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); return "shared"; }
    catch (e) { if (e.name === "AbortError") return "cancelled"; }
  }
  download(file); return "downloaded";
}

export function download(file) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
