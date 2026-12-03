import { parsePermit, SAMPLE_TEXT, normalizeText } from "./lib/parser.js";
import { extractFromFiles, describeExtraction } from "./lib/extract.js";
import { listPermits, getPermit, savePermit, deletePermit, newId, askPersist } from "./lib/store.js";
import { shareOrDownload, download, makeFile } from "./lib/export.js";
import { geocodeStops, drivingLine, parseStopLine, googleMapsUrl, appleMapsUrl, inRouteUrl } from "./lib/geo.js";

const $view = document.getElementById("view");
const COLORS = ["#d32f2f", "#1565c0", "#2e7d32", "#ef6c00", "#6a1b9a", "#00838f", "#ad1457", "#5d4037"];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let draft = null;        // permit being reviewed before saving
let maps = [];           // leaflet maps to clean up on navigation

function toast(msg, ms = 3500) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
}
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const fmtDate = iso => iso ? new Date(iso + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
function status(p) {
  const t = todayIso();
  if (p.expirationDate && p.expirationDate < t) return ["Expired", "bad"];
  if (p.effectiveDate && p.effectiveDate > t) return ["Starts " + fmtDate(p.effectiveDate), "warn"];
  if (p.effectiveDate || p.expirationDate) return ["Active", "ok"];
  return ["No dates", ""];
}
const title = p => (p.origin && p.destination) ? `${p.origin} → ${p.destination}` : (p.fileName || "Permit");
const stopsOf = p => (p.waypointsText || "").split("\n").map(s => s.trim()).filter(Boolean);
const colorOf = (p, i) => p.color || COLORS[i % COLORS.length];

function setView(html, wide = false) {
  maps.forEach(m => { try { m.stop(); m.off(); m.remove(); } catch {} }); maps = [];
  $view.className = wide ? "wide" : "";
  $view.innerHTML = html;
  window.scrollTo(0, 0);
}
function progressView(text) {
  setView(`<div class="card progress"><div class="spin"></div><div id="ptext">${esc(text)}</div><p class="mut small">Your permit stays on this iPad. Nothing is uploaded.</p></div>`);
  return t => { const e = document.getElementById("ptext"); if (e) e.textContent = t; };
}

// ---------------- routing ----------------
async function route() {
  const hash = location.hash.replace(/^#/, "") || "/";
  document.querySelectorAll("[data-nav]").forEach(a => a.classList.toggle("on",
    (a.dataset.nav === "map" && hash === "/map") || (a.dataset.nav === "permits" && hash !== "/map")));
  try {
    if (hash === "/map") return await mapAllView();
    if (hash === "/review") return draft ? reviewView() : (location.hash = "#/");
    const m = hash.match(/^\/permit\/([^/]+)(\/edit)?$/);
    if (m) {
      const p = await getPermit(m[1]);
      if (!p) { toast("That permit isn't on this iPad."); return (location.hash = "#/"); }
      if (m[2]) { draft = { ...structuredClone({ ...p, blobs: undefined }), blobs: p.blobs, editing: true }; return reviewView(); }
      return detailView(p);
    }
    return await homeView();
  } catch (e) {
    console.error(e);
    setView(`<div class="card"><div class="notice err">Something went wrong: ${esc(e.message || e)}</div><a class="btn" href="#/">Back to permits</a></div>`);
  }
}
addEventListener("hashchange", route);

// ---------------- home: load permits, then see them ----------------
async function homeView() {
  const permits = await listPermits();
  setView(`
    <h1>Load a permit</h1>
    <div class="card">
      <p class="mut" style="margin-top:0">Pick the permit PDF or photos of its pages. The app reads the route page, fills in the details, and you check them before saving.</p>
      <div class="row">
        <label class="filebtn acc">Choose PDF or photos<input id="f-any" type="file" accept="application/pdf,image/*" multiple></label>
        <label class="filebtn">Take a photo<input id="f-cam" type="file" accept="image/*" capture="environment"></label>
        <button class="sec" id="b-type">Type or paste permit</button>
        <button class="sec" id="b-sample">Try the sample permit</button>
      </div>
      <p class="mut small" style="margin-bottom:0">Several photos at once = the pages of one permit, in the order you pick them. Reading happens on this iPad.</p>
    </div>
    <h1>Your permits ${permits.length ? `<span class="mut small">(${permits.length})</span>` : ""}</h1>
    ${permits.length ? permits.map((p, i) => { const [s, k] = status(p); return `
      <a class="permit" href="#/permit/${p.id}"><span class="sw" style="background:${colorOf(p, i)}"></span>
        <div class="grow"><div class="t">${esc(title(p))}</div>
        <div class="m">${esc([p.permitNumber && "#" + p.permitNumber, p.issuingState, p.effectiveDate && `${fmtDate(p.effectiveDate)} – ${fmtDate(p.expirationDate)}`].filter(Boolean).join("  ·  "))}</div></div>
        <span class="badge ${k}">${esc(s)}</span><span class="badge">${p.points?.length ? `${p.points.length} stops on map` : "not on map yet"}</span></a>`; }).join("")
      : `<div class="card mut">No permits yet. Load one above and it will show up here.</div>`}
    ${permits.some(p => p.points?.length > 1) ? `<a class="btn" href="#/map">See all routes on one map</a>` : ""}
  `);
  const onFiles = async e => {
    const files = [...e.target.files]; if (!files.length) return;
    const upd = progressView("Opening the file…");
    try {
      const ex = await extractFromFiles(files, upd);
      const routeText = ex.routePageIndices.map(i => ex.pages[i].text).join("\n\n");
      draft = newDraft({
        fileName: files.length === 1 ? files[0].name : `${files.length} photos`, blobs: files,
        pages: ex.pages, routePageIndices: ex.routePageIndices, text: routeText,
        notes: describeExtraction(ex.pages, ex.routePageIndices)
      });
      location.hash = "#/review";
    } catch (err) {
      setView(`<div class="card"><div class="notice err">${esc(err.message || err)}</div>
        <p>You can still enter it by hand or paste the text.</p>
        <div class="row"><a class="btn" href="#/">Back</a></div></div>`);
    }
  };
  document.getElementById("f-any").onchange = onFiles;
  document.getElementById("f-cam").onchange = onFiles;
  document.getElementById("b-type").onclick = () => { draft = newDraft({ fileName: "Typed permit", pages: [], text: "", notes: "Entered by hand." }); location.hash = "#/review"; };
  document.getElementById("b-sample").onclick = () => {
    draft = newDraft({ fileName: "Sample NY Special Hauling Permit", pages: [{ index: 0, text: SAMPLE_TEXT, usedOCR: false }], routePageIndices: [0], text: SAMPLE_TEXT, notes: "Sample permit, for trying the map without a real file." });
    location.hash = "#/review";
  };
}

function newDraft({ fileName, blobs = [], pages, routePageIndices = [], text, notes }) {
  const fullText = pages.length ? pages.map(p => p.text).join("\n\n") : text;
  const f = parsePermit(text, fullText);
  return { id: newId(), createdAt: Date.now(), fileName, blobs, pages, routePageIndices, notes, text, ...fieldsFrom(f), dirty: false };
}
const fieldsFrom = f => ({ permitNumber: f.permitNumber, issuingState: f.issuingState, origin: f.origin, destination: f.destination,
  routeDescription: f.routeDescription, restrictions: f.restrictions, specialInstructions: f.specialInstructions,
  effectiveDate: f.effectiveDate || "", expirationDate: f.expirationDate || "", waypointsText: f.waypoints.join("\n"),
  routeRoads: f.routeRoads || [], directionSteps: f.directionSteps || [] });

// ---------------- review / edit ----------------
function reviewView() {
  const d = draft;
  const field = (id, label, val, type = "text") => `<div><label for="${id}">${label}</label><input id="${id}" type="${type}" value="${esc(val)}"></div>`;
  const area = (id, label, val, rows = 3) => `<label for="${id}">${label}</label><textarea id="${id}" rows="${rows}">${esc(val)}</textarea>`;
  setView(`
    <h1>${d.editing ? "Edit permit" : "Check the details"}</h1>
    ${d.notes ? `<div class="notice">${esc(d.notes)} Please check the details below. Reading a permit isn't perfect.</div>` : ""}
    ${d.pages.length > 1 ? `<div class="card"><h2>Which page has the route?</h2><div class="chips" id="chips">
      ${d.pages.map(p => `<span class="chip ${d.routePageIndices.includes(p.index) ? "on" : ""}" data-i="${p.index}">Page ${p.index + 1}</span>`).join("")}</div></div>` : ""}
    <div class="card">
      <div class="grid2">${field("v-origin", "Origin", d.origin)}${field("v-destination", "Destination", d.destination)}
        ${field("v-number", "Permit number", d.permitNumber)}${field("v-state", "Issuing state", d.issuingState)}
        ${field("v-eff", "Effective date", d.effectiveDate, "date")}${field("v-exp", "Expiration date", d.expirationDate, "date")}</div>
      ${area("v-route", "Authorized route (as written on the permit)", d.routeDescription, 5)}
      ${area("v-restr", "Restrictions", d.restrictions)}
      ${area("v-special", "Special instructions", d.specialInstructions)}
    </div>
    <div class="card"><h2>Stops to plot, in permit order</h2>
      <p class="mut small" style="margin-top:0">One per line, first to last. The map follows them in this order and never rearranges them. To pin a stop exactly, add <b>@ lat,lon</b> after it.</p>
      <textarea id="v-stops" rows="7">${esc(d.waypointsText)}</textarea></div>
    ${d.routeRoads?.length ? `<div class="card"><h2>Roads on this permit, in order</h2><p style="margin:0">${esc(d.routeRoads.join("  →  "))}</p>
      <p class="mut small" style="margin-bottom:0">${d.directionSteps?.length || 0} turn-by-turn lines were read. Roads can't be placed on the map by name alone, so the stops above are the towns and exits the permit names. Add a town along any road you want the line to follow.</p></div>` : ""}
    <div class="card"><h2>Text read from the permit</h2>
      <p class="mut small" style="margin-top:0">${d.pages.length ? "This is what the app read from the route page. Fix anything, then tap the button to refill the fields." : "Paste or type the permit text here, then tap the button to fill in the fields above."}</p>
      <textarea id="v-text" class="big">${esc(d.text)}</textarea>
      <div class="row" style="margin-top:10px"><button class="sec" id="b-refill">Fill the fields from this text</button></div></div>
    <div class="row"><button class="acc" id="b-save">${d.editing ? "Save changes" : "Save permit and map the route"}</button>
      <a class="btn sec" href="${d.editing ? "#/permit/" + d.id : "#/"}" id="b-cancel">Cancel</a></div>
  `);
  const g = id => document.getElementById(id);
  const collect = () => {
    Object.assign(d, { origin: g("v-origin").value.trim(), destination: g("v-destination").value.trim(), permitNumber: g("v-number").value.trim(),
      issuingState: g("v-state").value.trim().toUpperCase(), effectiveDate: g("v-eff").value, expirationDate: g("v-exp").value,
      routeDescription: g("v-route").value.trim(), restrictions: g("v-restr").value.trim(), specialInstructions: g("v-special").value.trim(),
      waypointsText: g("v-stops").value.split("\n").map(s => s.trim()).filter(Boolean).join("\n"), text: g("v-text").value });
  };
  $view.querySelectorAll("input,textarea").forEach(e => e.addEventListener("input", () => { if (e.id !== "v-text") d.dirty = true; }));
  const refill = () => {
    d.text = g("v-text").value;
    const full = d.pages.length ? d.pages.map(p => p.text).join("\n\n") : d.text;
    Object.assign(d, fieldsFrom(parsePermit(d.text, full)), { dirty: false });
    reviewView(); toast("Filled in from the text.");
  };
  g("b-refill").onclick = () => { if (!d.dirty || confirm("This replaces what you typed in the fields. Continue?")) refill(); };
  g("chips")?.addEventListener("click", e => {
    const i = e.target.dataset?.i; if (i == null) return;
    collect();
    const set = new Set(d.routePageIndices); set.has(+i) ? set.delete(+i) : set.add(+i);
    if (!set.size) return toast("Pick at least one page.");
    if (d.dirty && !confirm("Changing pages refills the fields and replaces what you typed. Continue?")) return;
    d.routePageIndices = [...set].sort((a, b) => a - b);
    d.text = d.routePageIndices.map(k => d.pages[k].text).join("\n\n");
    Object.assign(d, fieldsFrom(parsePermit(d.text, d.pages.map(p => p.text).join("\n\n"))), { dirty: false });
    reviewView();
  });
  g("b-cancel").onclick = () => { draft = null; };
  g("b-save").onclick = async () => {
    collect();
    if (!stopsOf(d).length && !d.origin) return toast("Add at least an origin and destination, or some stops.");
    const rec = { ...d }; delete rec.dirty; delete rec.editing;
    const prev = d.editing ? await getPermit(d.id) : null;
    if (prev) { // keep the plotted line only if the stops didn't change
      rec.createdAt = prev.createdAt; rec.color = prev.color;
      if (prev.waypointsText === rec.waypointsText) Object.assign(rec, { points: prev.points, failed: prev.failed, line: prev.line, straight: prev.straight, miles: prev.miles });
    }
    rec.color = rec.color || COLORS[(await listPermits()).length % COLORS.length];
    await savePermit(rec); askPersist();
    draft = null;
    const needsPlot = !rec.points?.length && stopsOf(rec).length >= 2;
    location.hash = "#/permit/" + rec.id;
    if (needsPlot) setTimeout(() => plotPermit(rec.id), 150);
  };
}

// ---------------- plotting ----------------
async function plotPermit(id, onStatus) {
  const p = await getPermit(id); if (!p) return;
  const lines = stopsOf(p);
  const say = onStatus || (t => { const e = document.getElementById("plot-status"); if (e) { e.hidden = false; e.textContent = t; } });
  if (lines.length < 2) { say("Need at least two stops to draw a route."); return; }
  const state = p.issuingState || "";
  const { points, failed, notes } = await geocodeStops(lines, say, { state });
  let result = { line: [], straight: true, miles: 0, errors: [] };
  if (points.length >= 2) { say("Drawing the driving path through the stops, in order…"); result = await drivingLine(points, say, { state }); }
  else if (points.length === 1) result.errors = ["Only one stop could be placed on the map, so there is no path to draw."];
  Object.assign(p, { points, failed, geoNotes: notes, line: result.line, straight: result.straight, miles: result.miles, routeErrors: result.errors, plottedAt: Date.now() });
  await savePermit(p);
  if (!onStatus && location.hash === "#/permit/" + id) await route();
  return p;
}

// ---------------- detail ----------------
function drawPermit(map, p, color) {
  const layer = L.layerGroup().addTo(map);
  if (p.line?.length > 1) L.polyline(p.line, { color, weight: 6, opacity: .85, dashArray: p.straight ? "2 10" : null }).addTo(layer);
  (p.points || []).forEach((pt, i, a) => {
    const end = i === 0 || i === a.length - 1;
    L.circleMarker([pt.lat, pt.lon], { radius: end ? 9 : 6, color: "#fff", weight: 2, fillColor: color, fillOpacity: 1 })
      .bindPopup(`<b>${esc(title(p))}</b><br>${i === 0 ? "Start" : i === a.length - 1 ? "End" : "Stop " + (i + 1)}: ${esc(pt.name)}`).addTo(layer);
  });
  return layer;
}
function baseMap(el) {
  const map = L.map(el, { zoomControl: true, zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false }).setView([42.4, -76.6], 7);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
  maps.push(map);
  return map;
}
const fitTo = (map, ps) => { const b = ps.flatMap(p => (p.line?.length ? p.line : (p.points || []).map(x => [x.lat, x.lon]))); if (b.length) map.fitBounds(b, { padding: [30, 30], animate: false }); };

async function detailView(p) {
  const [s, k] = status(p);
  const pts = p.points || [];
  const links = [["Open in Google Maps", googleMapsUrl(pts)], ["Open in Apple Maps", appleMapsUrl(pts)], ["Open in inRoute (Enroute)", inRouteUrl(pts)]];
  const dropped = links[0][1]?.dropped;
  const stops = stopsOf(p);
  const failedList = (p.failed || []).map(f => typeof f === "string" ? { name: f, reason: "no map match for that text" } : f);
  const missing = new Set(failedList.map(f => f.name));
  const pro = localStorage.getItem("inroutePro") === "1";
  const warn8 = pts.length > 8 && !pro && sessionStorage.getItem("dismiss8") !== "1";
  setView(`
    <p><a href="#/">← All permits</a></p>
    <div class="row" style="justify-content:space-between"><h1 style="margin:0">${esc(title(p))}</h1><span class="badge ${k}">${esc(s)}</span></div>
    <p class="mut">${esc([p.permitNumber && "Permit #" + p.permitNumber, p.issuingState, p.effectiveDate && `${fmtDate(p.effectiveDate)} – ${fmtDate(p.expirationDate)}`, p.miles && `about ${p.miles} miles`].filter(Boolean).join("  ·  "))}</p>
    <div class="card">
      <div class="row">
        <button class="acc" id="b-plot">${pts.length ? "Re-plot route" : "Plot route on map"}</button>
        ${pts.length >= 2 ? links.map(([t, l]) => l ? `<a class="btn sec" href="${esc(l.url)}" ${l.url.startsWith("http") ? 'target="_blank" rel="noopener"' : ""}>${t}</a>` : "").join("") : ""}
        <a class="btn sec" href="#/permit/${p.id}/edit">Edit</a>
        <button class="danger" id="b-del">Delete</button>
      </div>
      ${pts.length >= 2 ? `<h3>Route file for inRoute</h3>
      <div class="row"><button class="acc" id="b-share">Send to inRoute (share)</button>
        <button class="sec" id="b-inr">Save .inr file</button>
        <button class="sec" id="b-gpx">Save .gpx file</button><button class="sec" id="b-kml">Save .kml file</button></div>
      <p class="mut small" style="margin-bottom:0">${pts.length} stops, in permit order, as an inRoute file (.inr). In the share sheet pick <b>inRoute</b> (under "More" if you don't see it), or open the saved file from Files. </p>
      ${warn8 ? `<div class="notice" id="note8">Free inRoute only takes 8 places per import; inRoute Pro takes more. <button class="sec" id="b-dis8" style="min-height:36px;padding:6px 12px">Dismiss</button></div>` : ""}
      <label style="display:flex;gap:10px;align-items:center;margin:8px 0 0"><input type="checkbox" id="c-pro" style="width:22px;height:22px" ${pro ? "checked" : ""}> I have inRoute Pro (no 8-place limit)</label>` : ""}
      <div class="notice" id="plot-status" hidden></div>
      ${pts.length >= 2 && p.straight && !(p.routeErrors || []).length ? `<div class="notice err">Part of the line is just straight lines between stops. Tap "Re-plot route" when you have signal.</div>` : ""}
      ${failedList.length ? `<div class="notice err"><b>Couldn't place ${failedList.length} stop${failedList.length > 1 ? "s" : ""} on the map:</b><ul style="margin:6px 0 0 18px;padding:0">${failedList.map(f => `<li>${esc(f.name)}: ${esc(f.reason)}</li>`).join("")}</ul>Tap Edit to fix the spelling or pin one with <b>Name @ lat,lon</b>. The route below skips these.</div>` : ""}
      ${(p.geoNotes || []).length ? `<div class="notice">${p.geoNotes.map(esc).join("<br>")}</div>` : ""}
      ${(p.routeErrors || []).length ? `<div class="notice err"><b>Routing problems:</b><ul style="margin:6px 0 0 18px;padding:0">${p.routeErrors.map(e => `<li>${esc(e)}</li>`).join("")}</ul>${pts.length >= 2 ? "Dotted lines are straight lines between stops. The route file still exports. Tap Re-plot route to try again." : ""}</div>` : ""}
      ${dropped ? `<div class="notice">Google Maps only takes about 9 in-between stops, so ${dropped} of ${pts.length - 2} were skipped in that link (evenly spaced ones were kept). Use inRoute or Apple Maps for every stop.</div>` : ""}
      <div class="notice">The line is a normal driving path through your stops in permit order. It is <b>not</b> a truck-legal route. The permit's written route is what you follow.</div>
    </div>
    <div class="card"><div id="m1" class="map"></div></div>
    <div class="card"><h2>Stops in order</h2><ol class="stops">${stops.map(x => { const n = parseStopLine(x).name; return `<li class="${missing.has(n) ? "nogeo" : ""}">${esc(x)}${missing.has(n) ? " (not found)" : ""}</li>`; }).join("") || "<li class='mut'>None</li>"}</ol></div>
    <div class="card"><h2>Permit details</h2><dl>
      ${[["Authorized route", p.routeDescription], ["Restrictions", p.restrictions], ["Special instructions", p.specialInstructions]].map(([a, b]) => b ? `<dt>${a}</dt><dd>${esc(b)}</dd>` : "").join("")}
      <dt>File</dt><dd id="filelinks">${esc(p.fileName || "")}</dd></dl>
      ${typeof p.notes === "string" && p.notes ? `<p class="mut small">${esc(p.notes)}</p>` : ""}
      ${p.routeRoads?.length ? `<dt>Roads on the permit, in order</dt><dd>${esc(p.routeRoads.join("  →  "))}</dd>` : ""}
      ${p.pages?.length ? `<details><summary class="mut">Text read from the permit</summary><div class="pre">${esc(p.pages.map(x => x.text).join("\n\n--- next page ---\n\n"))}</div></details>` : ""}</div>
  `);
  const map = baseMap("m1");
  drawPermit(map, p, p.color || COLORS[0]); fitTo(map, [p]);
  if (p.blobs?.length) {
    const el = document.getElementById("filelinks"); el.textContent = "";
    p.blobs.forEach((b, i) => { const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.target = "_blank"; a.rel = "noopener"; a.textContent = (p.blobs.length > 1 ? `Open photo ${i + 1}` : `Open original (${p.fileName})`); a.style.marginRight = "14px"; el.appendChild(a); });
  }
  document.getElementById("b-share")?.addEventListener("click", async () => {
    const r = await shareOrDownload(p, "inr");
    if (r === "downloaded") toast("Saved the .inr file. Open it from Files and share it to inRoute.", 6000);
  });
  document.getElementById("b-inr")?.addEventListener("click", () => { download(makeFile(p, "inr")); toast("Saved to Downloads in Files.", 5000); });
  document.getElementById("b-gpx")?.addEventListener("click", () => { download(makeFile(p, "gpx")); toast("Saved to Downloads in Files.", 5000); });
  document.getElementById("b-kml")?.addEventListener("click", () => { download(makeFile(p, "kml")); toast("Saved to Downloads in Files.", 5000); });
  document.getElementById("b-dis8")?.addEventListener("click", () => { sessionStorage.setItem("dismiss8", "1"); document.getElementById("note8")?.remove(); });
  document.getElementById("c-pro")?.addEventListener("change", e => { localStorage.setItem("inroutePro", e.target.checked ? "1" : "0"); route(); });
  document.getElementById("b-plot").onclick = async e => { e.target.disabled = true; await plotPermit(p.id); };
  document.getElementById("b-del").onclick = async () => { if (confirm(`Delete "${title(p)}" from this iPad?`)) { await deletePermit(p.id); toast("Deleted."); location.hash = "#/"; } };
}

// ---------------- all routes ----------------
async function mapAllView() {
  const permits = await listPermits();
  const hidden = new Set(JSON.parse(localStorage.getItem("hiddenPermits") || "[]"));
  let hideExpired = localStorage.getItem("hideExpired") === "1";
  if (!permits.length) return setView(`<div class="card"><h2>No permits yet</h2><p>Load a permit and its route will show up here.</p><a class="btn" href="#/">Load a permit</a></div>`);
  setView(`<div class="mapfull"><div id="mall" style="height:100%"></div>
    <div class="legend"><b>Your permits</b>
      ${permits.map((p, i) => `<label><input type="checkbox" data-id="${p.id}"><span class="sw" style="background:${colorOf(p, i)}"></span>
        <span class="grow"><a href="#/permit/${p.id}">${esc(title(p))}</a>${p.points?.length ? "" : '<br><span class="mut small">not on map yet</span>'}${status(p)[1] === "bad" ? '<br><span class="mut small">expired</span>' : ""}</span></label>`).join("")}
      <label><input type="checkbox" id="hx" ${hideExpired ? "checked" : ""}><span>Hide expired</span></label>
      ${permits.some(p => !p.points?.length && stopsOf(p).length > 1) ? '<button class="sec" id="plotall" style="width:100%;margin-top:6px">Plot the rest</button><div class="small mut" id="pa"></div>' : ""}
    </div></div>`, true);
  const map = baseMap("mall");
  const layers = new Map();
  permits.forEach((p, i) => layers.set(p.id, drawPermit(map, p, colorOf(p, i))));
  const apply = () => {
    permits.forEach(p => {
      const off = hidden.has(p.id) || (hideExpired && status(p)[1] === "bad");
      const L_ = layers.get(p.id); off ? map.removeLayer(L_) : map.addLayer(L_);
      const cb = $view.querySelector(`input[data-id="${p.id}"]`); if (cb) cb.checked = !hidden.has(p.id);
    });
  };
  apply();
  const shown = permits.filter(p => !hidden.has(p.id));
  fitTo(map, shown.length ? shown : permits);
  $view.querySelectorAll("input[data-id]").forEach(cb => cb.onchange = () => {
    cb.checked ? hidden.delete(cb.dataset.id) : hidden.add(cb.dataset.id);
    localStorage.setItem("hiddenPermits", JSON.stringify([...hidden])); apply();
  });
  document.getElementById("hx").onchange = e => { hideExpired = e.target.checked; localStorage.setItem("hideExpired", hideExpired ? "1" : "0"); apply(); };
  const pa = document.getElementById("plotall");
  if (pa) pa.onclick = async () => {
    pa.disabled = true;
    for (const p of permits.filter(p => !p.points?.length && stopsOf(p).length > 1)) {
      await plotPermit(p.id, t => (document.getElementById("pa").textContent = `${title(p)}: ${t}`));
    }
    await route();
  };
}

// ---------------- boot ----------------
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("sw.js").catch(() => {});
route();
