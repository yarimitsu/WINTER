# WINTER: vessel navigation and science log

Last updated: 2026-12-27

One web app with two tabs, for the Beluga WINTER survey (Cook Inlet, 2027-2029):

- **Navigate** (mainly the navigation tablet): the survey chart with the boat's position from the device's GPS, layers that
  switch on and off, the eDNA sites, transect lines you can tap to steer along, waypoints, and recorded tracks.
- **Log** (mainly the science laptops): timed entries for CTD casts, eDNA, benthic trawls and acoustic transects, quick
  tags and notes, each with a position when one is available. Exports CSV files by date.

Both tabs work on every device. Each device stores its own data, by date, and they are merged later (below).

Both work with no internet once the app has been opened online. Starlink is the normal connection; losing it changes
nothing except the satellite imagery base map, *Sync time*, app updates, and OneDrive passing files between devices.

Address: https://winter.oceanbight.com

## Set up the navigation tablet (once, on wifi or Starlink)

1. Open https://winter.oceanbight.com in **Chrome**.
2. Keep the page open while it shows *Saving the maps on this device* (about 45 MB, once). *Options, Use with no signal*
   then says *Yes*.
3. *Options, Install WINTER* (or Chrome menu, *Add to Home screen*, *Install*). Close Chrome and open **WINTER** from the home screen.
4. Allow location: *Precise*, *While using the app*.
5. **Log** tab: give the tablet its name. It is asked once and remembered (*rename* changes it).
6. *Options*, **Save NOAA chart for the survey area** (about 4,000 tiles, roughly 60-80 MB). This is the raster NOAA
   chart, with soundings in feet, Homer to Chinitna Bay, with more detail around Tuxedni. Optional: the vector chart
   is always there.
7. Test: airplane mode, swipe the app closed, reopen it. The chart, boat, eDNA sites and waypoints should appear.

Android settings worth checking: *Settings, Apps, Chrome, Battery*: **Unrestricted**, so Android does not stop the
app. Keep the screen on while recording a track: the tablet records nothing with the screen off.

## Using it (the tablet)

- **Note** logs the time and position, then takes what you type. The **Log** tab works on the tablet too (quick tags, casts,
  trawls); everything the captain records, waypoints included, is in the merged CSV.
- **Mark** (waypoint at the boat), **press and hold** (waypoint anywhere), **Track** (record; the button is light blue while recording).
- **Track points** are saved every 5 seconds and at least 10 m apart, or once a minute when stopped. Positions worse than 100 m are left out.
- **Tap a transect line**: *Run line* shows how far left or right of the line the boat is, the bearing to steer for
  the next turn of the line, and the distance left. *Reverse* runs it the other way. Before reaching the line it
  shows distance and bearing to the start.
- **Tap a station** (eDNA site, previous eDNA, 2024 trawl, mooring): *Go to* shows distance, bearing and time to go.
- **Waypoints** lists saved waypoints and eDNA sites, nearest first, and the tracks below them.
- **Layers**: base map (vector chart, 50 m bathymetry, NOAA chart, imagery) and every layer from the chart viewer.
- **Options**: depth units (feet, fathoms, meters), installing, offline status, saving the NOAA chart, *Sync time*, storage.
- Bearings and course are true.

## Keeping the data safe

Everything (waypoints, tracks, log entries) is stored in the browser's database on that device.

- **Each track point, waypoint and log entry is written to storage the moment it is made**, with strict durability
  (flushed to disk before the write counts as done). If the app or tablet crashes, at most the point being written
  is lost.
- **A track left recording survives a crash or restart**: on reopening, the app restarts the GPS and carries on
  with the same track. If more than 6 hours have passed (left on overnight), it closes the old track where it stopped
  and starts a new one, so each day gets its own track.
- **The maps are downloaded once per device** (about 45 MB), while the screen shows the progress; keep the app open until it is
  done. After that they are opened from the device. An app update downloads only map files that have changed. Each browser keeps its own
  copy, so always open the app the same way (the installed icon is best; not a private window).
- The app asks Chrome to mark its storage **persistent**, so Android does not clear it when space is low.
  *Options, Storage* says whether that was granted.
- What you type in a note is saved as you type, before you tap Save.
- **What does lose it:** a dead disk or lost device, uninstalling the app, or clearing Chrome's site data. So keep a
  copy somewhere else:
  - **Laptops:** *Log, Choose shared folder*: a OneDrive folder. One file per date per laptop, rewritten within 20 seconds of a new entry and 5 minutes of
    new track points. After Chrome restarts it may be paused until you tap *Resume automatic backup*.
  - **Tablet:** *Waypoints* (or *Log*), *Send to shared folder* at the end of each day. With no internet, *Back up everything* and copy the file
    off the tablet.
- **If a browser's data are lost:** open the app again, name it, choose the same shared folder, and tap *Merge from shared folder*. That brings
  back every date from the files. (Tablet: *Merge backups*, and pick its files.)
- **Exports and *Back up everything* go to the browser's Downloads folder**, not to the shared folder. *Export GPX* is for other programs; merging does not need it.
- A red button appears on the map when there is data more than 8 hours old with no backup or export.
- **Use the website, not `index.html` from the folder.** A page opened from the folder keeps its data separately, and
  Chrome may not keep it. The Log tab says so in red.
- Deleting an entry, waypoint or track hides it; it stays in the database and in backups, marked `deleted`.
- The app runs in one window at a time per device: a second window waits.

## The laptop (Log tab)

Open https://winter.oceanbight.com in **Chrome or Edge** once online, then click **Log**. It works offline afterwards
at the same address. Give the device its name when asked: it is asked once and remembered (*rename* changes it).

**Not Firefox or Safari:** they cannot save to the shared folder by themselves. Every browser keeps its own maps,
device name and data, so use the same one each time. To move entries from another browser: *Back up now* there, then *Merge backups* here.

**Install it:** *Options, Install WINTER* (or in Chrome: three-dot menu, *Cast, save, and share, Install page as app*; in Edge:
three-dot menu, *Apps, Install this site as an app*). It gets its own icon in the Start menu and its own window, and the browser is less likely to clear its
data or to ask about the folder again. What was already logged in that browser stays.

**Choose the shared folder** when the Log tab asks, at the top. From then on every entry is in two places: the browser's
database and an ordinary file for that date in the folder.

- **Start** an operation: CTD cast, eDNA, Benthic trawl, Acoustic transect. A card opens with a timer, the station
  (filled with the line being run or the nearest eDNA site/waypoint within 1 km), fields (cast depth, Niskin depths,
  volume, scope, speed, RPM, bottom depth, EK80 file), milestone buttons (*At bottom*, *Bottle fired*, *On bottom*,
  *Haul back*, *Off bottom*), *+ Note* and *End*. Several can run at once (a trawl during a transect).
- **Quick tags** (Beluga, Birds, Ice, Weather, EK80...) and **+ Note**: the time is taken at the tap, then a box
  opens for notes. *Edit tags* changes the list.
- Tap any row in the log to edit the station, notes or position (typed as `60 07.25` and `152 36.20 W`, or
  decimal degrees).
- **Export CSV**: every operation, entry, waypoint and track point of the dates chosen under *Show*, in time order, with the
  Alaska date first, UTC and Alaska times, positions, `pos_source`, the transect running at the time, and charted depth at
  the position.

### GPS on the laptop

A laptop has a USB GPS puck or no GPS at all. Both work.

- **With a puck:** *Connect GPS puck*, choose its COM port (a Prolific puck shows as "Prolific USB-to-Serial") and baud
  rate (4800 is usual). After a restart it reconnects by itself if Chrome still allows the port; if not, connect it
  again. A COM port can be opened by **one program at a time**: if the EK80 is using the puck, the app cannot.
  Try each puck on its own laptop before the cruise: Windows 11 refuses some older Prolific chips.
- **Without one:** entries are timed, and get positions from another device's GPS when the backups are merged. The
  laptop's own Windows location (a guess from wifi or the internet address) is never recorded.

A timed GPX from another program can be used too: *Add positions from a track (GPX)*.

## Several surveys: everything is kept by date

Every entry, waypoint and track point belongs to one **Alaska date**. Surveys stay apart by their dates; nothing has to be
cleared between them.

- **Show** (Log tab, and *Waypoints, Tracks*) chooses the dates on the map, in the log and in the exports: the last 14 days,
  all dates, or one date. It goes back to the last 14 days when the app restarts or something new is recorded. Waypoints
  always stay on the map.
- **Days** (Log tab) lists every date with its entries, track points, and whether it is in the shared folder. *CSV* saves that
  date alone; on the tablet *Send* sends it again.
- **Files are named by date**, e.g. `2027-02-10_winter_Tablet_1a2b3c4d.json` in the shared folder (one per device per
  date, holding only that date) and `2027-02-10_winter_log_Tablet_exported_2027-02-10_1830.csv`. A finished date's file is written again only if
  something of that date is changed later.
- **A track left recording over midnight** goes on in a new track for the new date. An operation belongs to the date it started.
- Numbers (CTD 1, CTD 2...) go on from one survey to the next, so no two casts on a device share a number.

## Several devices, merged later

Every device (the tablet and each laptop) works alone: its own entries, its own track, its own backups.

**None of this needs the internet.** Logging, tracks, backups, merging and the CSV all work with no signal, once each
device has opened the website online before the cruise.

1. **Before the cruise, online**, on each device: open the website, wait for *Options* to say it is saved, give the
   device its own name in the Log tab, set up the backup folder (laptops), and stop it from sleeping (a sleeping
   laptop records no track). Being online also checks the device's clock.
2. **During the day:** tap *Track* on each device that has a GPS. Log on any of them.
3. **End of the day, each device puts its data in the shared folder:**
   - *Laptops* do it by themselves (Log tab, *Choose shared folder*, once): a small file per day, updated within 20 seconds
     of an entry and 5 minutes of new track points. With no internet it waits in the folder on the laptop, and OneDrive
     uploads it later.
   - *Tablet*: *Waypoints, Send to shared folder*, then pick OneDrive and the folder. It sends a file for every date
     not sent yet, so a day with no internet goes with the next. It needs internet.
4. **To merge:** when OneDrive has caught up, *Merge from shared folder* on a laptop. It takes the other devices' files that
   are new since last time. Then *Export CSV*.

Setting up the folder: make one OneDrive folder, share it with each account used, and have it sync on both laptops. In
File Explorer right-click it and choose *Always keep on this device*. Google Drive for desktop works the same way.

With no internet at all, *Back up now* and *Merge backups* do the same with files carried by hand.

Merging adds what is missing and keeps the latest edit of each entry, so it can be repeated daily, in any direction. If
the *same* entry was changed on two devices between merges, the later change wins.

**Best: merge on both laptops, every evening.** Each then holds everything. The exports are the same from any of them.

- Each track stays with its device: every GPS's full track is in the CSV as `TRACK` rows, never averaged or
  mixed, with `logger`, `gps_feed` and `device_id` on every row, and `op_id` ties milestones to
  their operation (both laptops can have a "CTD 1").
- **Positions:** an entry with no GPS of its own gets one from its own device's track, else from the merged track of the
  device with the most track points, else from an imported GPX. `pos_source` and `gps_feed` say which. This assumes all devices are
  on the same boat.
- ***Positions by GPS (CSV)*** lists for every entry what each device's GPS said at that moment, and how many meters it was
  from the entry's position.
- **Clocks:** *Options, Sync time* compares the device's clock with internet time, to a few tenths of a second. Do it on every
  device at the start of the day if there is internet. It also runs by itself every half hour while online, and all the time
  against a GPS puck. With no internet and no puck the last check is used. The *Devices* table shows the result. `ts_utc` is always the time as recorded; `clock_error_s`
  is how far off that clock was, and `ts_utc_corrected` is the time used for matching and sorting (corrected when the
  error is over 1 second). A clock marked *not checked* is not corrected.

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
| `js/gps.js` | Tablet GPS and USB GPS puck (Web Serial) |
| `WINTER-icon.png` | The icon drawing; `icon-*.png` are made from it |
| `js/backup.js` | Devices, clock checks, backup files and folder, merging |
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
| `tests/` | `node tests/test_nav.js` (48 checks); `node tests/test_browser.js [SHOT_DIR]` (42 checks in headless Chrome); `node tests/test_devices.js` (three devices: crash, merge, clocks, backup folder); `node tests/test_saved.js` (maps downloaded once, then opened from the device); `node tests/test_days.js` (two surveys: dates, files per date, midnight, upgrade of older data); `node tests/test_bathy.js [SHOT_DIR]` (bathymetry base map); `node tests/test_file.js` (opened from the folder) |
| `vendor/` | Leaflet 1.9.4 and fonts, so the app needs nothing from other sites |

Opening `index.html` straight from the folder also works for a look (not offline saving); its bathymetry and eDNA sites
come from `data/local_files.js`, which `tools/release.js` makes and git ignores.

On `localhost` the service worker is switched off so edits show at once. To try the app locally:
`python -m http.server 8080` in this folder, then open http://localhost:8080.
