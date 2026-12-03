# Pilot Permit (iPad web app)

Works in Safari on an iPad. No Mac, no Xcode, no App Store, no account. It is a static web app: a folder of files.

## What it does
1. **Load a permit**: pick a PDF or photos of its pages (or take a photo, type/paste the text, or try the sample).
   PDFs with real text are read directly; scans and photos are read with on-device text recognition (Tesseract). Nothing is uploaded.
2. **Check the details**: origin, destination, permit number, dates, route, restrictions, special instructions, and the ordered stop list. Everything is editable.
3. **Map it**: stops are looked up (OpenStreetMap Nominatim), then one driving path is drawn through them *in permit order* (OSRM public server) on an OpenStreetMap map. "All routes map" shows every permit in its own color with on/off boxes.
4. **Send the route to inRoute**: "Send to inRoute (share)" opens the iPad share sheet with a `.inr` file named like the route (for example `Elmira, NY to Buffalo, NY - SH-2026-11847.inr`). Pick inRoute in the sheet. You can also save the `.inr` file, or a plain `.gpx` / `.kml`, and there are links for Google Maps, Apple Maps and the `inroute://` scheme.

Permits (and the original files) are stored on the iPad in the browser's IndexedDB. Only place names/coordinates leave the device (to Nominatim/OSRM/OSM tiles) when you map a route.

## Route file format (inRoute)
- **Primary export is `.inr`**, which is what inRoute itself writes when you save a route on the iPad (Files shows it as "Custom inRoute File"). A file Dan saved from inRoute 8.8.2 is at `../samples/thruway.inr`.
- That file is **GPX 1.1 XML**, not a private binary format. Header: `creator="inRoute-v8.8.2"` and `xmlns:trp="http://www.garmin.com/xmlschemas/TripExtensions/v1"`. Body, in order:
  - a `<wpt>` for each place (name, optional comment/source/link, often `<sat>1</sat>`)
  - one `<rte>` named `Rte-…`, description `Now`, timezone in a `<link><text>America/New_York</text></link>`, then `<rtept>` entries that match the route stops, each with `<extensions><trp:ViaPoint/></extensions>`
  - a `<trk>` named `Trk-…` whose `<trkseg>` is the driving line (empty `<trkpt lat lon>` elements, six decimal places)
- This app writes the same layout: one `<wpt>` and one ViaPoint `<rtept>` per permit stop, in permit order, plus a `<trk>` of the plotted driving line. Extra pin-only waypoints that appear on the map but not in the route (Dan's file has one) are not added.
- **inRoute's public docs never mention `.inr`.** They list GPX, KML and XLSX for import (https://inroute.com/faq/can-i-import-from-files-or-other-apps/) and GPX (route + track) for export (https://inroute.com/faq/how-can-i-navigate-routes/). Opening our `.inr` inside inRoute has not been tried on a device yet.
- Ways in: share sheet → inRoute, or open the saved file from Files, or inRoute's map "More" menu then Import, or AirDrop, or drag-and-drop on iPad (https://inroute.com/faq/how-can-i-share-routes/).
- Free inRoute: 8 places per import; Pro: no limit. Tick "I have inRoute Pro" on a permit (saved on the device, off by default) to hide the 8-place note; the .inr is never capped either way.
- `.gpx` and `.kml` remain as secondary saves. Link scheme: https://inroute.com/url-scheme/ (`inroute://coordinates?loc=Name/lat/lon&loc=...`; order is kept; the app never sends `action=opt`).

## Putting it on the iPad
Needs to be served over **https** from somewhere the iPad can reach (service worker, camera and share all need https). Copy the `web/` folder to any static host, open the URL in Safari, then Share, **Add to Home Screen**. After the first load the app itself works offline; maps, place lookup and routing need internet. Reading a scan/photo downloads about 12 MB of text-recognition files the first time.
Free static hosts with an account: GitHub Pages, Netlify, Cloudflare Pages. The site holds no personal data (permits live only on the iPad).
To try it on a computer: `web-tools/serve.sh` then http://127.0.0.1:8080.

## Tests
- `cd web && npm test`: parser and export unit tests (Node, no packages).
- `cd web-tools && npm install && node e2e.mjs`: drives headless Chrome through PDF, scanned-PDF and photo uploads, saving, mapping (needs internet), and route-file validity. Unit tests also parse `samples/thruway.inr` and round-trip its waypoints through the `.inr` exporter.

## Notes and limits
- The drawn line is a normal car driving path through the stops, **not** a truck-legal route. The permit text is what governs.
- Reading permits is heuristic (port of the Swift parser in `../PilotPermit/Services/PermitParser.swift`, plus fixes). Always check the fields.
- Third-party code in `vendor/`: pdf.js (Apache-2.0), Tesseract.js + English data (Apache-2.0), Leaflet (BSD-2).
- Not tested on a real iPad (no device here); tested in desktop Chrome only.
