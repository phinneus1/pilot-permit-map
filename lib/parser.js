// Permit text -> fields. A port of PilotPermit/Services/PermitParser.swift
// (plus OCRService route-page scoring). Pure functions, no browser APIs.

const permitNumberLabels = ["permit number", "permit no.", "permit no", "permit #", "permit id",
  "authorization no.", "authorization no", "authorization number",
  "certificate no", "certificate number", "permit:"];
const originLabels = ["point of origin", "originating location", "origin location",
  "starting point", "start point", "from location", "from address", "origin:", "origin ", "from:"];
const destinationLabels = ["destination location", "destination address", "ending point",
  "end point", "to location", "to address", "destination:", "destination ", "to:"];
const routeLabels = ["authorized route", "approved route", "route of travel", "travel route",
  "proposed route", "route survey", "route description", "route of movement", "assigned route", "route:"];
const restrictionLabels = ["travel restrictions", "hours of travel", "hours of operation",
  "operating hours", "travel hours", "curfew", "no travel", "restrictions:", "restrictions"];
const specialLabels = ["special instructions", "special provisions", "special conditions",
  "additional conditions", "conditions of permit", "escort requirements",
  "pilot car requirements", "remarks", "notes:"];
const allLabels = [...permitNumberLabels, ...originLabels, ...destinationLabels, ...routeLabels,
  ...restrictionLabels, ...specialLabels,
  "effective date", "effective", "expires", "expiration date", "expiration",
  "valid from", "valid to", "valid until", "issue date", "issued",
  "start date", "end date", "permit number", "vehicle", "load",
  "dimensions", "axle", "weight", "company", "applicant", "insured"
].sort((a, b) => b.length - a.length);

const STATES = "NY|PA|OH|WV|VA|MD|NJ|CT|MA|VT|NH|ME|NC|SC|GA|FL|TN|KY|IN|IL|MI|WI|MN|IA|MO|AR|TX|OK|KS|NE|SD|ND|CO|NM|AZ|UT|NV|CA|OR|WA|ID|MT|WY|LA|MS|AL|DE|RI|DC";

export function emptyParsed() {
  return { permitNumber: "", issuingState: "", origin: "", destination: "", routeDescription: "",
    restrictions: "", specialInstructions: "", effectiveDate: null, expirationDate: null, waypoints: [],
    directionSteps: [], routeRoads: [] };
}

export function parsePermit(routeText, fullText) {
  const result = emptyParsed();
  const all = fullText || routeText || "";
  const routeFocus = routeText || all;
  result.issuingState = detectState(all);
  result.permitNumber = firstValue(all, permitNumberLabels) ?? detectPermitNumber(all) ?? "";
  const originRaw = cleanPlace(firstValue(all, originLabels) ?? "");
  const destRaw = cleanPlace(firstValue(all, destinationLabels) ?? "");
  const st = result.issuingState;
  const o = placeFromPermitField(originRaw, st), d = placeFromPermitField(destRaw, st);
  result.origin = o.label;
  result.destination = d.approx ? d.query : d.label;   // "I-86;PA;North East" -> "North East, PA"
  const sum0 = parseRouteSummary(all) || parseRouteSummary(routeFocus);
  result.routeDescription = (sum0 && sum0.legs.length >= 3 ? sum0.legs.join(", ") : null)
    ?? firstBlock(routeFocus, routeLabels) ?? firstBlock(all, routeLabels)
    ?? extractHighwaySequence(routeFocus);
  result.restrictions = firstBlock(all, restrictionLabels) ?? "";
  result.specialInstructions = firstBlock(all, specialLabels) ?? "";

  const dates = extractDates(all);
  result.effectiveDate = dates.effective;
  result.expirationDate = dates.expiration;

  // Turn-by-turn lines and the places they point at (exits "toward Duanesburg", "by FINDLEY LAKE NY")
  result.directionSteps = directionSteps(routeFocus);
  const summary = parseRouteSummary(all) || parseRouteSummary(routeFocus);
  result.routeRoads = roadSequence(result.directionSteps, summary);
  const stepText = result.directionSteps.join("\n") + (summary ? "\n" + summary.legs.filter(l => l.startsWith("@")).join("\n") : "");
  const anchors = anchorPlaces(stepText, st).map(a => a.state ? `${a.name}, ${a.state}` : a.name);

  let cityWaypoints = waypoints(result.origin, result.destination, result.routeDescription || routeFocus);
  // Keep any "City, ST" pairs from a written route; add anchors that are not already there; keep permit order
  const mids = cityWaypoints.slice(result.origin ? 1 : 0, result.destination ? -1 : undefined);
  const merged = [];
  for (const m of [...mids, ...anchors]) {
    const nm = x => String(x).split(",")[0];            // same town name in another state (default-state guess) is the same stop
    if (!merged.some(x => isSamePlace(x, m)) && !isSamePlace(nm(m), nm(result.origin)) && !isSamePlace(nm(m), nm(result.destination))) merged.push(m);
  }
  result.waypoints = [result.origin, ...merged, result.destination].filter(Boolean);
  return result;
}

/** Lines of a turn-by-turn table, cleaned: "0.40 PUTNAM RD SW Turn left onto PRINCETOWN RD 2.80". */
export function directionSteps(text) {
  const out = [];
  for (const raw of String(text).split("\n")) {
    const line = raw.replace(/\s+/g, " ").trim();
    const t = line.toLowerCase().replace(/[^a-z]/g, "");
    if (t.length >= 10 && TURN_RE.test(t)) out.push(line);
  }
  return out;
}

const ROAD_TOKEN = /\b(I|US|NY|PA|MA|CT|VT|NH|OH|NJ|ME)[-\s]?(\d{1,3}[A-Z]?)\b/g;
/** Ordered, de-duplicated list of numbered roads the permit uses ("I-890", "NY-7", "I-88", ...). */
export function roadSequence(steps, summary = null) {
  const seq = [];
  const push = r => { if (seq[seq.length - 1] !== r) seq.push(r); };
  const sources = summary && summary.legs.length ? summary.legs : steps.map(s => s.replace(/^[\d.\s]+/, "").replace(/\s+[\d.]+$/, "").replace(/^[^]*?\b(?:onto|on)\b/i, ""));
  for (const src of sources) {
    const ramp = /\bramp\b/i.test(src);
    const m = [...String(src).matchAll(ROAD_TOKEN)];
    if (!m.length || ramp) continue;
    push(`${m[0][1].toUpperCase()}-${m[0][2]}`);
  }
  return seq;
}

function firstValue(text, labels) {
  const block = firstBlock(text, labels, 2);
  if (block) {
    const line = block.split("\n").filter(Boolean)[0] ?? block;
    const t = line.trim();
    return t ? t : null;
  }
  return null;
}

function firstBlock(text, labels, maxLines = 12) {
  const lowered = text.toLowerCase();
  const sorted = [...labels].sort((a, b) => b.length - a.length);
  for (const label of sorted) {
    const idx = lowered.indexOf(label);
    if (idx < 0) continue;
    if (isDateContext(label, lowered, idx)) continue;
    let after = text.slice(idx + label.length);
    if (after.startsWith(":")) after = after.slice(1);
    after = after.replace(/^[ \t]+/, "");
    const lines = after.split("\n");
    const collected = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (i > 0 && startsWithLabel(line) && !(collected.length === 0 && startsWithOwn(line, labels))) break;
      if (line === "" && collected.length) {
        // OCR and PDFs often put a blank line between wrapped lines. Keep going across one blank
        // line in a multi-line block, unless what follows is another labeled field.
        const next = (lines[i + 1] ?? "").trim();
        if (maxLines <= 2 || next === "" || startsWithLabel(next)) break;
        continue;
      }
      if (line !== "") collected.push(line);
      if (collected.length >= maxLines) break;
    }
    const value = collected.join("\n").trim();
    if (value.length >= 2) return value;
  }
  return null;
}

// First line may itself start with one of this field's own labels ("RESTRICTIONS:" then "No travel ...").
function startsWithOwn(line, labels) {
  const lower = line.toLowerCase();
  return labels.some(l => lower.startsWith(l));
}

function startsWithLabel(line) {
  const lower = line.toLowerCase();
  return allLabels.some(label => lower.startsWith(label) &&
    (lower.length === label.length || lower[label.length] === ":" || lower[label.length] === " "));
}

function isDateContext(label, lowered, index) {
  if (!["from:", "from ", "to:", "to "].includes(label)) return false;
  const w = lowered.slice(Math.max(0, index - 18), index);
  return w.includes("valid") || w.includes("effective") || w.includes("expires");
}

function cleanPlace(raw) {
  let s = raw;
  for (const sep of [" destination", " dest", " to:", "  to "]) {
    const i = s.toLowerCase().indexOf(sep);
    if (i > 0) s = s.slice(0, i);
  }
  s = s.replace(/^[\[\]():\-•· ]+|[\[\]:\-•· ]+$/g, "");
  return s.replace(/\s+/g, " ");
}

function detectPermitNumber(text) {
  const patterns = [
    /\b(?:permit|authorization|certificate)\s*(?:no\.?|number|#)?\s*[:.]?\s*([A-Z]{1,4}[-\s]?\d{4,}[A-Z0-9-]*)/i,
    /\b([A-Z]{2,4}-?\d{4,8}(?:-\d{2,6})?)\b/i
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m) return m[1].replace(/ /g, "").toUpperCase();
  }
  return null;
}

const stateNames = [["new york","NY"],["pennsylvania","PA"],["ohio","OH"],["west virginia","WV"],["virginia","VA"],
  ["maryland","MD"],["new jersey","NJ"],["connecticut","CT"],["massachusetts","MA"],["vermont","VT"],
  ["new hampshire","NH"],["maine","ME"],["north carolina","NC"],["south carolina","SC"],["georgia","GA"],
  ["florida","FL"],["tennessee","TN"],["kentucky","KY"],["indiana","IN"],["illinois","IL"],["michigan","MI"],
  ["wisconsin","WI"],["minnesota","MN"],["iowa","IA"],["missouri","MO"],["arkansas","AR"],["texas","TX"],
  ["oklahoma","OK"],["kansas","KS"],["nebraska","NE"],["south dakota","SD"],["north dakota","ND"],
  ["colorado","CO"],["new mexico","NM"],["arizona","AZ"],["utah","UT"],["nevada","NV"],["california","CA"],
  ["oregon","OR"],["washington","WA"],["idaho","ID"],["montana","MT"],["wyoming","WY"],["louisiana","LA"],
  ["mississippi","MS"],["alabama","AL"],["delaware","DE"],["rhode island","RI"],["nysdot","NY"],
  ["penndot","PA"],["odot","OH"],["commonwealth of pennsylvania","PA"],["state of new york","NY"]];

function detectState(text) {
  const lower = text.toLowerCase();
  for (const [name, abbr] of stateNames) if (lower.includes(name)) return abbr;
  const m = text.match(new RegExp(`\\b(${STATES})\\s*(?:DOT|DEPARTMENT OF TRANSPORTATION)\\b`, "i"));
  if (m) return m[1].toUpperCase();
  const dot = text.match(/\bdot\.([a-z]{2})\.gov/i);        // www.dot.ny.gov/nypermits
  if (dot) return dot[1].toUpperCase();
  const counts = {};                                           // most common state-route prefix, e.g. NY-337
  for (const r of text.matchAll(new RegExp(`\\b(${STATES})-\\d{1,3}[A-Z]?\\b`, "g"))) counts[r[1]] = (counts[r[1]] || 0) + 1;
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return top && top[1] >= 3 ? top[0] : "";
}

// ---- dates (stored as "YYYY-MM-DD" strings so time zones never shift them) ----
const MONTHS = ["january","february","march","april","may","june","july","august","september","october","november","december"];
function iso(y, m, d) {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
export function parseDate(raw) {
  const s = raw.trim();
  let m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/);
  if (m) return iso(+m[3], +m[1], +m[2]);
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^([A-Za-z]+) (\d{1,2}), (\d{4})$/);
  if (m) {
    const key = m[1].toLowerCase();
    const mi = MONTHS.findIndex(n => n === key || n.slice(0, 3) === key);
    if (mi >= 0) return iso(+m[3], mi + 1, +m[2]);
  }
  return null;
}
function firstDateIn(text) {
  for (const p of [/\b[A-Z][a-z]+ \d{1,2}, \d{4}\b/, /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/, /\b\d{4}-\d{2}-\d{2}\b/]) {
    const m = text.match(p);
    if (m) { const d = parseDate(m[0]); if (d) return d; }
  }
  return null;
}
function firstDateAfter(labels, text) {
  const lowered = text.toLowerCase();
  for (const label of [...labels].sort((a, b) => b.length - a.length)) {
    const i = lowered.indexOf(label);
    if (i < 0) continue;
    const d = firstDateIn(text.slice(i + label.length, i + label.length + 80));
    if (d) return d;
  }
  return null;
}
function extractDates(text) {
  let effective = firstDateAfter(["effective date","effective","valid from","start date","begins","issue date","issued"], text);
  let expiration = firstDateAfter(["expiration date","expires","expiration","valid to","valid until","valid thru","valid through","end date","ending"], text);
  if (!effective || !expiration) {
    const m = text.match(/(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\s*(?:to|through|thru|–|-|—)\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i);
    if (m) {
      const a = parseDate(m[1]), b = parseDate(m[2]);
      if (a && b) { effective = effective || a; expiration = expiration || b; }
    }
  }
  return { effective, expiration };
}

// ---- route ----
const HWY = `\\b(?:I|US|UH|SH|SR|TH|FM|CR|${STATES})[-\\s]?\\d{1,3}[A-Z]?(?:\\s+(?:North|South|East|West|N|S|E|W))?\\b`;
export function extractHighwaySequence(text) {
  const parts = [...text.matchAll(new RegExp(HWY, "gi"))].map(m => m[0]);
  const unique = [];
  for (const p of parts) if ((unique[unique.length - 1] || "").toLowerCase() !== p.toLowerCase()) unique.push(p);
  return unique.join(" to ");
}

// Leading words that get swept into a "City, ST" match ("From Elmira, NY").
const LEAD = /^(?:(?:From|Then|To|Thru|Via|Proceed|Continue|Take|Turn|Head|Follow|Exit|Enter|Left|Right|At|On|In|Onto|Into|Toward|Towards|North|South|East|West|Northbound|Southbound|Eastbound|Westbound|The|And|Of|Near)\s+)+/;

export function waypoints(origin, destination, route) {
  const points = [];
  if (origin) points.push(origin);
  const re = /\b([A-Z][A-Za-z.'\-]+(?:\s+[A-Z][A-Za-z.'\-]+){0,3}),\s*([A-Z]{2})\b/g;
  for (const m of route.matchAll(re)) {
    if (!new RegExp(`^(?:${STATES})$`).test(m[2])) continue;
    const name = m[1].replace(LEAD, "");
    if (!name || !looksLikePlace(name)) continue;
    const city = `${name}, ${m[2]}`;
    if (!isSamePlace(city, origin) && !isSamePlace(city, destination)) {
      if (!points.length || !isSamePlace(points[points.length - 1], city)) points.push(city);
    }
  }
  if (destination) points.push(destination);
  return points;
}

/** "SW", "Campbell Rd", "I-86 Ramp" are road bits, not towns. */
function looksLikePlace(n) {
  const t = n.trim();
  if (t.length < 3) return false;
  if (/^[NSEW]{1,3}$/i.test(t)) return false;
  if (ROADISH.test(t) || ROAD_WORDS.test(t) || /\d/.test(t)) return false;
  if (/^(?:ramp|exit|unnamed|frontage)\b/i.test(t)) return false;
  return true;
}

function isSamePlace(a, b) {
  const norm = s => s.toLowerCase().replace(/[.,]/g, "").replace(/\s+/g, " ").trim();
  const na = norm(a), nb = norm(b);
  if (!na || !nb) return false;
  return na === nb || na.includes(nb) || nb.includes(na);
}


// ---- OCR clean-up (scans of NY permits come out with NV- for NY-, 1-88 for I-88, Tum for Turn) ----
export function cleanOcr(text) {
  return String(text ?? "")
    .replace(/\b(?:NV|WY|MY|NW)-(?=\d{1,3}[A-Z]?\b)/g, "NY-")
    .replace(/(^|[^A-Za-z0-9])[1l|Il]-(?=\d{2,3}\b)/g, "$1I-")
    .replace(/\bTum\b/g, "Turn").replace(/\bTam\b/g, "Turn")
    .replace(/\bConlinue\b|\bConinue\b|\bContinus\b|\bCommue\b/gi, "Continue")
    .replace(/[ \t]+$/gm, "");
}

// ---- turn-by-turn lines ("Turn right onto NY-7", "Merge onto I-88", "Take Exit 24 toward ...") ----
const TURN_RE = /(turn(?:left|right)|tum(?:left|right)|turnrg|turnlef|tumrg|tumlef|rghtonto|leftonto|rightonto|mergeonto|mergeon|continuestraight|conlinuestraight|coninuestraight|continuestraighton|takeex|takethe|roundabout|bear(?:left|right)|keep(?:left|right)|makeau|uturn|enterthe)/;
export function directionLineCount(text) {
  let n = 0;
  for (const line of String(text).split("\n")) {
    const t = line.toLowerCase().replace(/[^a-z]/g, "");
    if (t.length >= 10 && TURN_RE.test(t)) n++;
  }
  return n;
}

const TITLE_SMALL = new Set(["of", "the", "and", "at", "on"]);
export function titleCase(s) {
  return String(s).toLowerCase().replace(/\b([a-z])([a-z.']*)/g, (m, a, b, off, str) => {
    const w = a + b;
    if (off > 0 && TITLE_SMALL.has(w)) return w;
    return a.toUpperCase() + b;
  });
}
const isAllCaps = s => /[A-Z]/.test(s) && !/[a-z]/.test(s);
const ROADISH = /^(?:(?:I|US|NY|PA|MA|CT|OH|NJ|VT|NH|ME|RT|RTE|SR|CR|CO|HWY)[-\s]?\d+[A-Z]?|[A-Z]{1,2}[-\s]?\d+[A-Z]?)$/i;
const ROAD_WORDS = /\b(?:rd|road|st|street|ave|avenue|blvd|dr|drive|ln|lane|pkwy|parkway|tpke|turnpike|hwy|highway|route|ramp|expy|expressway|thruway|frontage|exit|bridge)\b/i;

/** Place names an NYS-style direction line points to: "toward US-20/NY-7/Duanesburg", "by FINDLEY LAKE NY". */
export function anchorPlaces(text, state = "") {
  const out = [];
  const add = (name, st) => {
    let n = name.replace(/\s+/g, " ").replace(/^[\s,;:@\-]+|[\s,;:.\-]+$/g, "");
    if (n.length < 3 || ROADISH.test(n) || ROAD_WORDS.test(n) || /\d/.test(n)) return;
    if (/\b(?:park|pk|point|pt)\b/i.test(n) && n.split(" ").length > 3) return;
    n = (isAllCaps(n) ? titleCase(n) : n).replace(/\bP[tl]\.?$/i, "Point").replace(/\bSt\.? Pk\b/i, "State Park");
    const key = n.toLowerCase();
    if (out.some(o => o.key === key)) return;
    out.push({ key, name: n, state: st || state });
  };
  const t = String(text).split("\n").map(l => l.replace(/\s+\d{1,3}(?:[.,]\d{1,2})?\s*$/, "")).join("\n");
  // "... toward A/B/C Place"
  for (const m of t.matchAll(/\b(?:toward|towards|to|@)\s+([^\n;]{3,120})/gi)) {
    for (const part of m[1].split("/")) {
      const seg = part.trim();
      if (/^(?:the|a|an|your|each|next|left|right|onto|exit|ramp|bridge)\b/i.test(seg)) continue;
      if (/^[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,2}$/.test(seg) || (isAllCaps(seg) && seg.split(" ").length <= 3)) add(seg);
    }
  }
  // "by FINDLEY LAKE NY"  /  "near Scotia"
  for (const m of t.matchAll(/\b(?:by|near|at)\s+([A-Z][A-Za-z.' -]{2,30}?)\s+(NY|PA|MA|CT|VT|NH|NJ|OH|ME|MD|WV|VA)\b/g)) add(m[1], m[2]);
  return out;
}

/** "I-86;PA;North East" -> "North East, PA".  "UNK G E RD, 0.6mi S of Scotia" -> "Scotia" (label kept elsewhere). */
export function placeFromPermitField(raw, state = "") {
  let s = String(raw ?? "").replace(/^[\[\](){}\s:.-]+|[\]\s]+$/g, "").trim();
  const semi = s.split(/\s*;\s*/);
  if (semi.length >= 3 && /^[A-Z]{2}$/.test(semi[1])) {
    return { label: s, query: `${titleCase(semi[2])}, ${semi[1]}`, state: semi[1], approx: true };
  }
  const near = s.match(/\b\d+(?:\.\d+)?\s*(?:mi|miles?)\.?\s*(?:[NSEW]{1,3}\s+)?(?:of|from)\s+([A-Za-z][A-Za-z .'-]{2,40})$/i);
  if (near) {
    const place = isAllCaps(near[1]) ? titleCase(near[1]) : near[1].trim();
    return { label: s, query: `${place}${state ? ", " + state : ""}`, state, approx: true };
  }
  return { label: s, query: s, state, approx: false };
}

/** The abbreviated "Route:" / "Route Summary" road list some state permits print: "==>START<==A, B, C==>END<==" */
export function parseRouteSummary(text) {
  const m = String(text).match(/={1,2}>\s*([^\n<]+?)\s*<==\s*((?:(?!==>)[\s\S])+?)\s*==>\s*([^\n<]+?)\s*<==/);
  if (!m) return null;
  const roads = m[2].split(/,\s*(?![^()]*\))/).map(r => r.replace(/\s+/g, " ").trim()).filter(Boolean);
  return { start: m[1].trim(), end: m[3].trim(), legs: roads };
}

// ---- page scoring (which page holds the route) ----
export function letterCount(s) { return (s.match(/\p{L}/gu) || []).length; }

export function routeScore(text) {
  const t = text.toLowerCase();
  const phrases = [["authorized route",14],["approved route",14],["travel route",12],["route of travel",12],
    ["proposed route",8],["route survey",12],["route description",10],["directions",6],["via ",3],
    ["proceed",4],["then take",5],["restrictions",4],["no travel",5],["oversize",2],["special hauling",4],
    ["pilot car",3],["escort",2],["origin",3],["destination",3]];
  let score = 0;
  for (const [p, w] of phrases) if (t.includes(p)) score += w;
  const hw = /\b(?:I|US|UH|SH|SR|TH|FM|CR|NY|PA|OH|WV|VA|MD|NJ|CT|MA|VT|NH|ME|NC|SC|GA|FL|TN|KY|IN|IL|MI|WI|MN|IA|MO|AR|TX|OK|KS|NE|SD|ND|CO|NM|AZ|UT|NV|CA|OR|WA|ID|MT|WY|LA|MS|AL|DE|RI|DC)[-\s]?\d{1,3}[A-Z]?\b|\b(?:Interstate|Hwy|Highway|Route)\s+\d{1,3}\b/gi;
  score += (t.match(hw) || []).length * 3;
  score += Math.min(directionLineCount(text), 40) * 6; // real turn-by-turn tables win over summaries
  return score;
}

/** Runs of consecutive pages that hold a turn-by-turn table. */
export function findDirectionRuns(pages) {
  const turns = pages.map(p => p.turnLines ?? directionLineCount(p.text));
  const maxTurns = Math.max(0, ...turns);
  if (maxTurns < 4) return [];
  const thr = Math.max(3, Math.floor(maxTurns * 0.25));
  const runs = [];
  pages.forEach((p, i) => {
    if (turns[i] < thr) return;
    const last = runs[runs.length - 1];
    if (last && last[last.length - 1] === p.index - 1) last.push(p.index); else runs.push([p.index]);
  });
  return runs;
}

/** pages: [{index, text, routeScore, turnLines?}] -> array of page indices to use as route pages.
 *  If any page is a turn-by-turn table (many "Turn right onto…/Merge onto…" lines) those pages (and the
 *  contiguous pages around them that continue the table) are the route pages. Otherwise fall back to scoring. */
export function pickRoutePages(pages) {
  if (!pages.length) return [];
  const turns = pages.map(p => p.turnLines ?? directionLineCount(p.text));
  const maxTurns = Math.max(...turns);
  if (maxTurns >= 4) {
    const runs = findDirectionRuns(pages);
    // The same list is often printed twice (on the permit itself and again on the attached route survey).
    // Use the last copy: it is the attachment the surveyor signs, and it is the one drivers are pointed to.
    return runs[runs.length - 1];
  }
  const max = Math.max(...pages.map(p => p.routeScore));
  if (max <= 0) return pages.map(p => p.index);
  const threshold = Math.max(Math.floor(max * 60 / 100), 8);
  const chosen = pages.filter(p => p.routeScore >= threshold).map(p => p.index);
  const first = Math.min(...chosen);
  if (first + 1 < pages.length && !chosen.includes(first + 1)) {
    const next = pages[first + 1];
    if (next.routeScore >= Math.floor(threshold / 2) && letterCount(next.text) > 40) {
      chosen.push(first + 1); chosen.sort((a, b) => a - b);
    }
  }
  return chosen;
}

export function normalizeText(s) {
  return s.replace(/\u00a0/g, " ").replace(/\r\n?/g, "\n").trim();
}

export const SAMPLE_TEXT = `NEW YORK STATE DEPARTMENT OF TRANSPORTATION
SPECIAL HAULING PERMIT

Permit Number: SH-2026-11847
Effective Date: 11/10/2026
Expiration Date: 11/14/2026

Origin: Elmira, NY
Destination: Buffalo, NY

AUTHORIZED ROUTE:
From Elmira, NY via I-86 West / NY-17 West to Hornell, NY, then I-86 West
to I-390 North at Avoca, NY, then I-390 North to I-90 West (New York State
Thruway) to Buffalo, NY.

RESTRICTIONS:
No travel from 7:00 AM to 9:00 AM and 4:00 PM to 6:00 PM Monday through Friday
in Erie County. No travel on holidays. Maximum width 12' 0". Height 13' 6".
Speed not to exceed 55 mph.

SPECIAL INSTRUCTIONS:
Front and rear escort required. Certified pilot car operators must maintain
radio contact with the load. Oversize load banners and flashing amber lights
required at all times.`;
