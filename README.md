# WINTER: vessel navigation and science log

Last updated: 2026-12-27

One web app with two tabs, for the Beluga WINTER survey (Cook Inlet, 2027-2029):

- **Navigate** (mainly the navigation tablet): the survey chart with the boat's position from the device's GPS, layers that
  switch on and off, the eDNA sites, transect lines you can tap to steer along, waypoints, and recorded tracks.
- **Log** (mainly the science laptops): timed entries for CTD casts, eDNA, benthic trawls and acoustic transects, quick
  tags and notes, each with a position when one is available. One **Backup** button saves everything as a zip.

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
  trawls); everything the captain records, waypoints included, is in the backup.
- **Mark** (waypoint at the boat), **press and hold** (waypoint anywhere), **Track** (record; the button is light blue while recording).
- **Track points** are saved every 5 seconds and at least 10 m apart, or once a minute when stopped. Positions worse than 100 m are left out.
- **Tap a transect line**: *Run line* shows how far left or right of the line the boat is, the bearing to steer for
  the next turn of the line, and the distance left. *Reverse* runs it the other way. Before reaching the line it
  shows distance and bearing to the start.
- **Tap a station** (eDNA site, previous eDNA, 2024 trawl, mooring): *Go to* shows distance, bearing and time to go.
- **Waypoints** lists saved waypoints and eDNA sites, nearest first, and the tracks below them.
- **Layers**: base map (50 m bathymetry by default, vector chart, NOAA chart, imagery) and the layers from the chart viewer, except
  wrecks, obstructions / foul areas, ENC coverage and the mooring buffer. The NOAA chart shows wrecks and obstructions.
- **The map opens in Cook Inlet** and centers on the device only when it is there (the extent of the vector chart, 58.8 to 61.5 N,
  149.4 to 154.2 W). Elsewhere the position is shown at the top but the map stays.
- **On a phone** the speed, course, depth and position are one thin row, and the buttons are behind **Menu** (a red dot there means a track
  is being recorded). *Log* and *Map* at the top right switch between the two. Tablets and laptops keep every button on the map.
- **GPS lost**, small and red at the top left of the map: no new position for 15 seconds.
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
  - **Every device, at the end of each day: tap *Backup*** (below the map, or in *Log*). It goes to Downloads: copy it off the device.
    On a laptop where a shared folder has been chosen, *Backup* in the *Log* tab puts it in that folder instead (`winter_everything_Laptop-1_1a2b3c4d.zip`,
    replaced each time); if the folder cannot be used it goes to Downloads and says so. The two below are optional.
  - **Laptops:** *Log, Choose shared folder*: a OneDrive folder. One file per date per laptop, rewritten within 20 seconds of a new entry and 5 minutes of
    new track points. After Chrome restarts it may be paused until you tap *Resume shared folder* or *Backup*.
  - **Tablet:** *Waypoints* (or *Log*), *Send to shared folder*, when there is internet.
- **If a browser's data are lost:** open the app again, name it, choose the same shared folder, and tap *Merge from shared folder*. That brings
  back every date from the files. (Tablet: *Merge backups*, and pick its files.)
- ***Backup* saves one zip to the browser's Downloads folder**, e.g. `winter_backup_Tablet_2027-02-10_1830.zip`, with every date on that device (whatever *Show* says):
  the log as CSV tables (below), `waypoints_tracks.gpx` for other programs, and `winter_backup.json`, the complete copy that *Merge backups* reads.
- **Use the website, not `index.html` from the folder.** A page opened from the folder keeps its data separately, and
  Chrome may not keep it.
- Deleting an entry, waypoint or track hides it; it stays in the database and in backups, marked `deleted`.
- The app runs in one window at a time per device: a second window waits.

## The laptop (Log tab)

Open https://winter.oceanbight.com in **Chrome or Edge** once online, then click **Log**. It works offline afterwards
at the same address. Give the device its name when asked: it is asked once and remembered (*rename* changes it).

**Not Firefox or Safari:** they cannot save to the shared folder by themselves. Every browser keeps its own maps,
device name and data, so use the same one each time. To move entries from another browser: *Backup* there, then *Merge backups* here.

**Install it:** *Options, Install WINTER* (or in Chrome: three-dot menu, *Cast, save, and share, Install page as app*; in Edge:
three-dot menu, *Apps, Install this site as an app*). It gets its own icon in the Start menu and its own window, and the browser is less likely to clear its
data or to ask about the folder again. What was already logged in that browser stays.

**Choose the shared folder** (optional; below the log, next to *Backup*). Once per laptop. From then on every entry is in two places: the browser's
database and an ordinary file for that date in the folder.

- **Start** an operation: CTD cast, eDNA, Benthic trawl, Acoustic transect. A card opens with a timer, the station
  (filled with the line being run or the nearest eDNA site/waypoint within 1 km), fields (cast depth,
  scope, speed, RPM, bottom depth, EK80 file), samples, milestone buttons (*At bottom*, *Bottle fired*, *On bottom*,
  *Haul back*, *Off bottom*), *+ Note* and *End*. Several can run at once (a trawl during a transect).
- **Cast code:** every cast, trawl and transect gets a short code from its start time (Alaska), such as `C20270210-1432` (C CTD, E eDNA, T trawl,
  A acoustic). **Type it as the Station in the CTD header**: that links the CTD file to the cast.
- **Samples** (CTD and eDNA casts): tap *+ Samples*, choose the type, type the depths (`2, 10, 45`) and the number of replicates, *Add samples*. One row is made per
  bottle or filter, with an ID to write on the label (`E20270210-1432-01`), or type over it with your own. Depth, replicate, volume and notes can be
  edited in the table. An ID used twice turns red.
- **Quick tags** (Beluga, Birds, Ice, Weather, EK80...) and **+ Note**: the time is taken at the tap, then a box
  opens for notes. *Edit tags* changes the list.
- Tap any row in the log to edit it, also after a cast has ended: its fields, samples, station, notes or position (typed as `60 07.25` and `152 36.20 W`, or
  decimal degrees).
- **Tapped late, or forgot to tap End?** Tap the row and correct the **time**. The position becomes the one the track had then, and the time of the
  tap is kept in the backup's tables. A time in the future, or an end before the start, is refused.
- **Backup** is below the log. The rest that is not logging (days, merge, devices) is under **Merge and settings** at the bottom of the tab.
- If something needs checking (a sample ID missing or used twice, a depth that is not a number, a code used on two devices, two transects running at
  once), Backup says so. The file is saved all the same; correct the entry and tap *Backup* again.

### The tables in the backup

| Table | One row per | Joined by |
|---|---|---|
| `events.csv` | thing logged: cast, eDNA, trawl, transect, milestone, tag, note, waypoint | `event_id`; `parent_event_id` and `transect_event_id` point to other events; `device_id` |
| `measurements.csv` | value (long format): `event_id, variable, seq, value, unit, source` | `event_id` |
| `samples.csv` | bottle or filter: type, depth, replicate, volume | `sample_id` (the label), `event_id` |
| `tracks.csv` | track recorded by one device on one date | `track_id`, `device_id` |
| `track_points.csv` | GPS point | `track_id` |
| `devices.csv` | tablet or laptop | `device_id` |
| `data_dictionary.csv` | column or variable, with its unit and meaning | |

Times are corrected for the device's
clock error. Read IDs as text. Join bottles and measurements to `events` separately, not to each other: both
have many rows per cast. In R:

    f <- "winter_backup_Laptop-1_2027-02-10_1830.zip"
    d <- tempfile(); unzip(f, exdir = d)
    events <- read.csv(file.path(d, "events.csv"), colClasses = c(time_utc = "character"))
    meas <- read.csv(file.path(d, "measurements.csv"))
    ctd <- merge(events[events$event_type == "ctd", ], meas[meas$variable == "cast_depth", ], by = "event_id")

### The database: log, CTD profiles and nutrients joined

    python tools/build_database.py FOLDER

Use a folder **outside this repository**, which is public. The first run makes the subfolders:

- `log/`: one zip from *Backup*, on a device where everything has been merged.
- `ctd/`: Sea-Bird `.cnv` files after Derive and Bin Average, one row per depth bin.
- `nutrients/`: lab results as `.csv` with a `sample_id` column and `PO4, SiOH4, NO3, NO2, NH4` (or long: `sample_id, analyte, value, unit`).

It makes `winter.sqlite` and the same tables as CSV in `tables/`:

    events ──< measurements
       ├──< ctd_files ──< ctd_data       one row per depth bin of each cast
       └──< samples ──< nutrients        one row per nutrient of each sample

The database refuses a row whose cast or sample does not exist. What does not match is not loaded and is listed in `problems.txt`, with the
casts that have no CTD file yet. A CTD file with no cast code is matched by time (one logged CTD cast within 15 minutes), and listed to be checked.
The database is made again from the inputs each time: correct the inputs, not the database. The views `ctd_profiles` and `nutrients_by_station`
have the station, time and position joined on. In R, with no extra packages:

    events <- read.csv("tables/events.csv"); ctd <- read.csv("tables/ctd_data.csv")
    profiles <- merge(ctd, events[, c("event_id", "station", "time_utc", "latitude", "longitude")], by = "event_id")

New kinds of lab results keyed by sample (eDNA detections, for example) join the same way as nutrients.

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

- **Show** (Log tab, and *Waypoints, Tracks*) chooses the dates on the map and in the log (a backup always has them all): the last 14 days,
  all dates, or one date. It goes back to the last 14 days when the app restarts or something new is recorded. Waypoints
  always stay on the map.
- **Days** (Log tab) lists every date with its entries, track points, and whether it is in the shared folder. On the
  tablet *Send* sends that date again.
- **Files are named by date**, e.g. `2027-02-10_winter_Tablet_1a2b3c4d.json` in the shared folder (one per device per
  date, holding only that date). A finished date's file is written again only if
  something of that date is changed later.
- **A track left recording over midnight** goes on in a new track for the new date. An operation belongs to the date it started.
- Numbers (CTD 1, CTD 2...) go on from one survey to the next, so no two casts on a device share a number.

## Several devices, merged later

Every device (the tablet and each laptop) works alone: its own entries, its own track, its own backups.

**None of this needs the internet.** Logging, tracks, backups and merging all work with no signal, once each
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
   are new since last time. Then *Backup* there for one file with everything.

Setting up the folder: make one OneDrive folder, share it with each account used, and have it sync on both laptops. In
File Explorer right-click it and choose *Always keep on this device*. Google Drive for desktop works the same way.

Without a shared folder or internet: tap *Backup* on each device, copy the zips to one of them, and pick them all in *Merge backups*.

Merging adds what is missing and keeps the latest edit of each entry, so it can be repeated daily, in any direction. If
the *same* entry was changed on two devices between merges, the later change wins.

**Best: merge on both laptops, every evening.** Each then holds everything. Their backups then hold the same data.

- Each track stays with its device: every GPS's full track is in `track_points.csv`, never averaged or
  mixed. `tracks.csv` gives its device, and `parent_event_id` in `events.csv` ties milestones to
  their operation (both laptops can have a "CTD 1").
- **Positions:** an entry with no GPS of its own gets one from its own device's track, else from the merged track of the
  device with the most track points, else from an imported GPX. `position_source` says which. This assumes all devices are
  on the same boat.
- **Clocks:** *Options, Sync time* compares the device's clock with internet time, to a few tenths of a second. Do it on every
  device at the start of the day if there is internet. It also runs by itself every half hour while online, and all the time
  against a GPS puck. With no internet and no puck the last check is used. The *Devices* table shows the result. In the backup's tables `clock_error_s`
  is how far off that clock was, and `time_utc` is the time used for matching and sorting (corrected when the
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
| `tools/build_database.py` | Joins the log from a backup, CTD files and nutrients into a SQLite database |
| `tools/release.js` | Prepare a release (see above) |
| `tests/` | `node tests/test_nav.js` (51 checks); `node tests/test_browser.js [SHOT_DIR]` (in headless Chrome; needs Python for the export and database); `node tests/test_devices.js` (three devices: crash, merge, clocks, backup folder); `node tests/test_saved.js` (maps downloaded once, then opened from the device); `node tests/test_days.js` (two surveys: dates, files per date, midnight, upgrade of older data); `node tests/test_bathy.js [SHOT_DIR]` (bathymetry base map); `node tests/test_defaults.js [SHOT_DIR]` (default layers and view, position outside Cook Inlet, GPS lost); `node tests/test_file.js` (opened from the folder) |
| `vendor/` | Leaflet 1.9.4 and fonts, so the app needs nothing from other sites |

Opening `index.html` straight from the folder also works for a look (not offline saving); its bathymetry and eDNA sites
come from `data/local_files.js`, which `tools/release.js` makes and git ignores. Do not log a survey there: its entries are
separate from the website's and may not be kept. The app says so only in *Options*.

On `localhost` the service worker is switched off so edits show at once. To try the app locally:
`python -m http.server 8080` in this folder, then open http://localhost:8080.
