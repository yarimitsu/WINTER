# WINTER: vessel navigation and science log

Last updated: 2026-12-25

One web app with two tabs, for the Beluga WINTER survey (Cook Inlet, 2027-2029):

- **Navigate** (the captain's tablet): the survey chart with the boat's position from the tablet's GPS, layers that
  switch on and off, the eDNA sites, transect lines you can tap to steer along, waypoints, and recorded tracks.
- **Log** (the science laptop): timed entries for CTD casts, eDNA, benthic trawls and acoustic transects, quick
  tags and notes, each with a position when one is available. Exports one CSV.

Both work with no internet once the app has been opened online. Starlink is the normal connection; losing it changes
nothing except the satellite imagery base map.

**Not for navigation.** Charted depths are NOAA ENC at chart datum (MLLW), not a sounder. Use it beside the vessel's
chartplotter and radar.

Address: https://winter.oceanbight.com


## Set up the captain's tablet (once, on wifi or Starlink)

1. Open https://winter.oceanbight.com in **Chrome**.
2. Chrome menu, *Add to Home screen*, *Install*. Close Chrome and open **WINTER** from the home screen.
3. Allow location: *Precise*, *While using the app*.
4. Wait a minute for the app and chart (41 MB) to be saved. *Options* then shows *Use with no signal: Yes*.
5. *Options*, **Save NOAA chart for the survey area** (about 4,000 tiles, roughly 60-80 MB). This is the raster NOAA
   chart, with soundings in feet, Homer to Chinitna Bay, with more detail around Tuxedni. Optional: the vector chart
   is always there.
6. Test: airplane mode, swipe the app closed, reopen it. The chart, boat, eDNA sites and waypoints should appear.

Android settings worth checking: *Settings, Apps, Chrome, Battery*: **Unrestricted**, so Android does not stop the
app. Keep the screen on while recording a track: the tablet records nothing with the screen off.

## Using it (the tablet)

- **Mark** (waypoint at the boat), **press and hold** (waypoint anywhere), **Track** (record).
- **Tap a transect line**: *Run line* shows how far left or right of the line the boat is, the bearing to steer for
  the next turn of the line, and the distance left. *Reverse* runs it the other way. Before reaching the line it
  shows distance and bearing to the start.
- **Tap a station** (eDNA site, previous eDNA, 2024 trawl, mooring): *Go to* shows distance, bearing and time to go.
- **Waypoints** lists saved waypoints and eDNA sites, nearest first, and the tracks below them.
- **Layers**: base map (vector chart, 50 m bathymetry, NOAA chart, imagery) and every layer from the chart viewer.
- **Options**: depth units (feet, fathoms, meters), offline status, saving the NOAA chart.
- Bearings and course are true.

## Keeping the data safe

Everything (waypoints, tracks, log entries) is stored in the browser's database on that device.

- **Each track point, waypoint and log entry is written to storage the moment it is made**, with strict durability
  (flushed to disk before the write counts as done). If the app or tablet crashes, at most the point being written
  is lost.
- **A track left recording survives a crash or restart**: on reopening, the app restarts the GPS and carries on
  with the same track. If more than 6 hours have passed (left on overnight), it closes the old track where it stopped
  and starts a new one, so each day gets its own track.
- The app asks Chrome to mark its storage **persistent**, so Android does not clear it when space is low.
  *Options, Storage* says whether that was granted.
- **What does delete it:** uninstalling the app, or clearing Chrome's site data. So **export at the end of each day**:
  *Waypoints, Export GPX* on the tablet (all waypoints and tracks), and *Export CSV* and *Backup (JSON)* on the
  laptop. Copy the files off the device. A red **Export waypoints and tracks** button appears on the map when there
  is data more than 8 hours old that has not been exported.

## The laptop (Log tab)

Open https://winter.oceanbight.com in **Chrome or Edge** once online, then click **Log**. It works offline afterwards
at the same address (install it from the address bar for a separate window). Name the logger when asked.

- **Start** an operation: CTD cast, eDNA, Benthic trawl, Acoustic transect. A card opens with a timer, the station
  (filled with the line being run or the nearest eDNA site/waypoint within 1 km), fields (cast depth, Niskin depths,
  volume, scope, speed, RPM, bottom depth, EK80 file), milestone buttons (*At bottom*, *Bottle fired*, *On bottom*,
  *Haul back*, *Off bottom*), *+ Note* and *End*. Several can run at once (a trawl during a transect).
- **Quick tags** (Beluga, Birds, Ice, Weather, EK80...) and **+ Note**: the time is taken at the tap, then a box
  opens for notes. *Edit tags* changes the list.
- Tap any row in the log to edit the station, notes or position (typed as `60 07.25` and `152 36.20 W`, or
  decimal degrees).
- **Export CSV**: every operation, entry and track point, in time order, with UTC and Alaska times, positions,
  `pos_source`, the transect running at the time, and charted depth at the position.

### GPS on the laptop

Windows has no GPS of its own, so the log needs one of these:

1. **Serial/USB GPS**: *Connect serial GPS*, choose the COM port and baud rate (4800 is usual for NMEA). A COM port
   can be opened by **one program at a time**: if the EK80 is using the ship's GPS port, the app cannot open it too.
   Options: a second USB GPS puck for the laptop; a GPS that outputs on two ports; or a serial splitter (for
   example com0com with hub4com, or a commercial "virtual serial port splitter") that shares one GPS between the EK80
   and the browser.
2. **No GPS on the laptop**: entries are still timed. Export the tablet's GPX at the end of the day, then on the
   laptop *Add positions from a track (GPX)*: at export, entries with no position get one from the tablet's track by
   time (`pos_source = imported-track-interp`). This needs the two clocks to agree: check the laptop clock against
   GPS time before the cruise. Times are always written as UTC and Alaska time, whatever the laptop's time zone.

**Merging two loggers:** *Backup (JSON)* on one, *Merge backup* on the other, then Export CSV.

## Updating the data or the app

The chart and project layers come from `../chart_viewer/chart_data.js` (built by `../scripts/build_chart_viewer.R`).
The eDNA sites come from the newest `../eDNA/edna_candidate_sites_*.csv` (the chart viewer's CSV export).

The bathymetry grid is rebuilt only if its source changes: `Rscript tools/build_bathy.R`.

After changing any of these, or any app file, run:

    node tools/release.js

It copies the chart, rebuilds `data/plan.gpx` (the eDNA sites layer), and stamps the version numbers in `sw.js`.
Then commit and push. Installed copies pick up the new version the next time they are opened online, then say so;
reopen the app to use it. Do this before the cruise, not at sea.

## Files

| File | Role |
|---|---|
| `index.html`, `style.css` | Page and styles |
| `js/nav.js` | Pure functions: distance, bearing, line following, formats, GPX, NMEA, interpolation, CSV |
| `js/db.js` | IndexedDB storage |
| `js/gps.js` | Tablet GPS and serial NMEA (Web Serial) |
| `js/chart.js` | Chart and project layers from `chart_data.js` (same styles as the chart viewer) |
| `js/bathy.js` | 50 m bathymetry base map and its depth readout |
| `js/app.js` | Navigate tab: map, GPS, waypoints, tracks, go-to, layers, offline |
| `js/log.js` | Log tab |
| `sw.js` | Service worker: keeps the app, chart and NOAA tiles on the device |
| `data/chart_data.js` | Copy of the chart viewer's data (41 MB) |
| `data/bathy.bin` | 50 m bathymetry grid, Homer to Chinitna (2.6 MB, generated) |
| `tools/build_bathy.R` | Builds `data/bathy.bin` from `COOK INLET/GIS/layers/bath/CI_bath.tif` |
| `data/modis_land.jpg` | Satellite picture on land: NASA MODIS Terra, 11 March 2023 (generated) |
| `tools/build_modis.py` | Downloads and builds `data/modis_land.jpg` |
| `data/plan.gpx` | eDNA sites (generated) |
| `tools/release.js` | Prepare a release (see above) |
| `tests/` | `node tests/test_nav.js` (48 checks); `node tests/test_browser.js [SHOT_DIR]` (41 checks in headless Chrome); `node tests/test_bathy.js [SHOT_DIR]` (bathymetry base map); `node tests/test_file.js` (opened from the folder) |
| `vendor/` | Leaflet 1.9.4 and fonts, so the app needs nothing from other sites |

Opening `index.html` straight from the folder also works for a look (not offline saving); its bathymetry and eDNA sites
come from `data/local_files.js`, which `tools/release.js` makes and git ignores.

On `localhost` the service worker is switched off so edits show at once. To try the app locally:
`python -m http.server 8080` in this folder, then open http://localhost:8080.
