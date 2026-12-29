"""Join the field log, CTD profiles and nutrient results into one SQLite database.

    python tools/build_database.py FOLDER

FOLDER (kept outside this repository, which is published) holds the inputs; the first run makes the
subfolders:
    log/        one zip from the app: Log tab, Show: All dates, Export tables, on a device where
                everything has been merged
    ctd/        Sea-Bird .cnv files, after Derive and Bin Average (one row per depth bin)
    nutrients/  lab results as .csv: a sample_id column and one column per nutrient
                (PO4, SiOH4, NO3, NO2, NH4), or long: sample_id, analyte, value, unit
It writes winter.sqlite and a tables/ folder with the same tables as CSV. Both are made again from
the inputs every time: correct the inputs, not the database. Nothing that fails to match is
loaded silently: it is listed on screen and in problems.txt.

A CTD file is joined to its cast by the cast code (C20270210-1432) typed as the Station in the CTD
header or contained in the file name; without one, by its start time, if exactly one CTD
cast was logged within 15 minutes. Needs only Python's own library.
"""
import csv, io, os, re, sqlite3, sys, zipfile
from datetime import datetime
from math import isfinite, sin, radians
from pathlib import Path

MATCH_MIN = 15
# Sea-Bird variable: (column, unit, meaning). Several names for one column: the first present is used
CTD_COLS = [
    ("depth_m", "m", "Depth of the bin (salt water)", ["depsm"]),
    ("pressure_db", "db", "Pressure", ["prdm", "prsm", "pr"]),
    ("temperature_c", "deg C", "Temperature, ITS-90", ["tv290c", "t090c"]),
    ("salinity_psu", "PSU", "Practical salinity", ["sal00"]),
    ("conductivity_s_m", "S/m", "Conductivity", ["c0s/m"]),
    ("sigma_t", "kg/m3", "Density, sigma-t", ["sigma-t00"]),
    ("oxygen_mg_l", "mg/L", "Dissolved oxygen, SBE 43", ["sbeox0mg/l"]),
    ("oxygen_sat_pct", "%", "Dissolved oxygen, percent saturation", ["sbeox0ps"]),
    ("fluorescence_mg_m3", "mg/m3", "Chlorophyll fluorescence, WET Labs ECO", ["fleco-afl"]),
    ("turbidity_ntu", "NTU", "Turbidity, WET Labs ECO", ["turbwetntu0"]),
    ("beam_attenuation_per_m", "1/m", "Beam attenuation, C-Star", ["cstarat0"]),
    ("beam_transmission_pct", "%", "Beam transmission, C-Star", ["cstartr0"]),
    ("ph", "", "pH", ["ph"]),
    ("par", "as in the CTD file", "Photosynthetically active radiation", ["par"]),
    ("n_scans", "", "Scans averaged in the bin", ["nbin"]),
]
IGNORED = {"scan", "times", "timej", "flag", "v0", "v1", "v2", "v3", "v4", "v5", "dz/dtm", "svcm", "avgsvcm",
           "oxsatmg/l", "potemp090c", "density00", "sigma-\xe900"}      # can be worked out from the others
ANALYTES = {"po4": "PO4", "sioh4": "SiOH4", "si(oh)4": "SiOH4", "no3": "NO3", "no2": "NO2", "nh4": "NH4"}
CODE = re.compile(r"C\d{8}-\d{4}[b-k]?(?![0-9])", re.I)

# table: (columns with types, constraints). Columns of the log tables come from the app's export
SCHEMA = f"""
CREATE TABLE devices (device_id TEXT PRIMARY KEY, device_name TEXT);
CREATE TABLE events (event_id TEXT PRIMARY KEY, event_code TEXT, event_type TEXT NOT NULL, label TEXT,
  parent_event_id TEXT REFERENCES events, transect_event_id TEXT REFERENCES events, device_id TEXT REFERENCES devices,
  date_alaska TEXT, time_alaska TEXT, time_utc TEXT NOT NULL, end_time_utc TEXT, station TEXT, latitude REAL, longitude REAL, position_source TEXT,
  end_latitude REAL, end_longitude REAL, end_position_source TEXT, notes TEXT, time_tapped_utc TEXT, end_time_tapped_utc TEXT, clock_error_s REAL);
CREATE TABLE measurements (event_id TEXT NOT NULL REFERENCES events, variable TEXT NOT NULL, seq INTEGER NOT NULL, value TEXT, unit TEXT, source TEXT,
  PRIMARY KEY (event_id, variable, seq));
CREATE TABLE samples (sample_id TEXT NOT NULL PRIMARY KEY COLLATE NOCASE CHECK (TRIM(sample_id) != ''), event_id TEXT NOT NULL REFERENCES events, sample_type TEXT, depth_m REAL, replicate INTEGER, volume_l REAL, notes TEXT);
CREATE TABLE tracks (track_id TEXT PRIMARY KEY, device_id TEXT REFERENCES devices, start_time_utc TEXT, end_time_utc TEXT, n_points INTEGER);
CREATE TABLE track_points (point_id TEXT PRIMARY KEY, track_id TEXT NOT NULL REFERENCES tracks, time_utc TEXT, latitude REAL, longitude REAL, speed_kn REAL, course_true REAL, accuracy_m REAL, gps TEXT);
CREATE TABLE ctd_files (ctd_file TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events, matched_by TEXT NOT NULL, header_station TEXT, instrument_start TEXT, serial_number TEXT, n_bins INTEGER);
CREATE TABLE ctd_data (ctd_file TEXT NOT NULL REFERENCES ctd_files, event_id TEXT NOT NULL REFERENCES events, {', '.join(c[0] + ' REAL' for c in CTD_COLS)},
  PRIMARY KEY (ctd_file, depth_m));
CREATE TABLE nutrients (sample_id TEXT NOT NULL COLLATE NOCASE REFERENCES samples, analyte TEXT NOT NULL, value REAL, qualifier TEXT, unit TEXT, lab_file TEXT,
  PRIMARY KEY (sample_id, analyte));
CREATE TABLE data_dictionary ("table" TEXT, name TEXT, kind TEXT, unit TEXT, description TEXT);
CREATE INDEX ctd_event ON ctd_data (event_id);
CREATE INDEX point_track ON track_points (track_id);
CREATE VIEW ctd_profiles AS SELECT e.event_code, e.station, e.date_alaska, e.time_utc, e.latitude, e.longitude, d.* FROM ctd_data d JOIN events e USING (event_id);
CREATE VIEW nutrients_by_station AS SELECT e.event_code, e.station, e.date_alaska, e.time_utc, e.latitude, e.longitude, s.depth_m, s.replicate, n.*
  FROM nutrients n JOIN samples s USING (sample_id) JOIN events e USING (event_id);
"""
LOG_TABLES = ["devices", "events", "measurements", "samples", "tracks", "track_points", "data_dictionary"]
DICTIONARY = [
    ("ctd_files", "ctd_file", "", "Key. Name of the binned Sea-Bird file"), ("ctd_files", "event_id", "", "events.event_id of the CTD cast"),
    ("ctd_files", "matched_by", "", "code (cast code in the header or file name) or time (nearest logged cast): check the ones matched by time"),
    ("ctd_files", "header_station", "", "Station typed in the CTD header"), ("ctd_files", "instrument_start", "", "Cast start by the CTD's own clock"),
    ("ctd_files", "serial_number", "", "Serial number of the temperature sensor"), ("ctd_files", "n_bins", "", "Rows in ctd_data"),
    ("ctd_data", "ctd_file", "", "ctd_files.ctd_file. Key together with depth_m"), ("ctd_data", "event_id", "", "events.event_id of the CTD cast"),
    *[("ctd_data", c, u, d) for c, u, d, _ in CTD_COLS],
    ("nutrients", "sample_id", "", "samples.sample_id. Key together with analyte"), ("nutrients", "analyte", "", "PO4, SiOH4, NO3, NO2, NH4"),
    ("nutrients", "value", "", "Concentration. Blank with a qualifier: below or above that limit"), ("nutrients", "qualifier", "", "As reported, such as <0.05"),
    ("nutrients", "unit", "", "As given in the lab file. Blank: the file did not say"), ("nutrients", "lab_file", "", "File it came from"),
]


def number(text):
    try:
        n = float(text)
        return n if isfinite(n) else None
    except (TypeError, ValueError):
        return None


def depth_from_pressure(p, lat):
    """Depth in meters from pressure in decibars (UNESCO 1983), for files with no depth column."""
    x = sin(radians(lat)) ** 2
    g = 9.780318 * (1 + (5.2788e-3 + 2.36e-5 * x) * x) + 1.092e-6 * p
    return ((((-1.82e-15 * p + 2.279e-10) * p - 2.2512e-5) * p + 9.72659) * p) / g


def read_cnv(path):
    head, rows = [], []
    with open(path, encoding="latin-1") as f:
        for line in f:
            (head if line[:1] in "*#" else rows).append(line.rstrip("\r\n"))
    text = "\n".join(head)
    find = lambda pattern: (re.search(pattern, text, re.I | re.M) or [None, ""])[1].strip()
    names = [m[1].strip().lower() for m in re.finditer(r"^# name \d+ = ([^:]+(?::(?=[A-Za-z]))?[^:]*):", text, re.M)]
    bad = number(find(r"^# bad_flag = (\S+)"))
    start = None
    m = re.search(r"^\* cast\s+\d+\s+(\d+ \w+ \d{4} \d\d:\d\d:\d\d)", text, re.M)
    if m:
        start = datetime.strptime(m[1], "%d %b %Y %H:%M:%S")
    elif find(r"^# start_time = (\w+ \d+ \d{4} \d\d:\d\d:\d\d)"):
        start = datetime.strptime(find(r"^# start_time = (\w+ \d+ \d{4} \d\d:\d\d:\d\d)"), "%b %d %Y %H:%M:%S")
    data = []
    for r in rows:
        v = r.split()
        if len(v) != len(names):                                  # wide numbers can run together: columns are 11 wide
            v = [r[i:i + 11].strip() for i in range(0, len(r), 11)]
        if len(v) == len(names):
            data.append([None if number(x) == bad else number(x) for x in v])
        elif r.strip():
            raise ValueError("a row does not have one value for each column")
    return dict(station=find(r"^\*\*\s*Station\s*:(.*)$"), serial=find(r"^\* Temperature SN = (\S+)"), names=names, start=start, data=data,
                binned=bool(re.search(r"^# interval = (meters|decibars)", text, re.I | re.M)))


def check_samples(head, rows, codes, problems):
    """IDs must be there and differ, or nothing is built. A number that is not one is left out and listed."""
    at = {c: head.index(c) for c in ("sample_id", "event_id", "depth_m", "replicate", "volume_l")}
    seen, stop = {}, []
    for n, r in enumerate(rows, 2):
        name, cast = (r[at["sample_id"]] or "").strip(), codes.get(r[at["event_id"]]) or "a cast not in the log"
        if not name:
            stop.append(f"no sample ID: {cast}, depth {r[at['depth_m']] or 'blank'}, replicate {r[at['replicate']] or 'blank'} (samples.csv row {n})")
        elif name.lower() in seen:
            stop.append(f"sample ID {name} is on {seen[name.lower()]} and again on {cast} (samples.csv row {n})")
        seen.setdefault(name.lower(), cast)
        r[at["sample_id"]] = name
        for c in ("depth_m", "replicate", "volume_l"):
            v = number(r[at[c]])
            if r[at[c]] is not None and (v is None or v < 0 or (c == "replicate" and (v != int(v) or v < 1))):
                problems.append(f"Sample {name} ({cast}): {c} \"{r[at[c]]}\" is not a possible value, left blank")
                r[at[c]] = None
    if stop:
        sys.exit("Correct these in the app (tap the cast in the log) and export again:\n  " + "\n  ".join(stop))


def load_log(db, folder, problems):
    zips = sorted(folder.glob("*.zip"))
    if len(zips) != 1:
        sys.exit(f"{folder} should hold exactly one zip, and has {len(zips)}. In the app: Log tab, Show: All dates, Export tables. Keep only the newest there.")
    with zipfile.ZipFile(zips[0]) as z:
        have = {n[:-4] for n in z.namelist()}
        if not set(LOG_TABLES) <= have:
            sys.exit(f"{zips[0].name} is not a full tables export (missing: {', '.join(sorted(set(LOG_TABLES) - have))}). Export it again with the current app.")
        for t in LOG_TABLES:
            rows = list(csv.reader(io.TextIOWrapper(z.open(f"{t}.csv"), "utf-8-sig", newline="")))
            head, rows = rows[0], [[x if x != "" else None for x in r] for r in rows[1:]]
            cols = ", ".join(f'"{c}"' for c in head)
            if t == "samples":
                check_samples(head, rows, dict(db.execute("SELECT event_id, event_code FROM events")), problems)
            db.executemany(f'INSERT INTO {t} ({cols}) VALUES ({", ".join("?" * len(head))})', rows)
    for code, n in db.execute("SELECT event_code, COUNT(*) FROM events WHERE event_code IS NOT NULL GROUP BY LOWER(event_code) HAVING COUNT(*) > 1"):
        problems.append(f"{n} casts have the code {code}: probably one cast logged on two devices")
    for label, variable, value in db.execute("SELECT COALESCE(e.event_code, e.label), m.variable, m.value FROM measurements m JOIN events e USING (event_id) WHERE m.source = 'entered' AND m.unit IS NOT NULL"):
        if number(value) is None:
            problems.append(f"{label}: {variable} \"{value}\" is not a number (kept as typed)")
    return zips[0].name


def load_ctd(db, folder, problems):
    casts = db.execute("SELECT event_id, event_code, time_alaska, latitude FROM events WHERE event_type = 'ctd'").fetchall()
    seen, unknown = {}, set()
    for path in sorted(folder.rglob("*.cnv")):
        try:
            c = read_cnv(path)
        except ValueError as err:
            problems.append(f"CTD {path.name}: not loaded, {err}")
            continue
        if not c["binned"]:
            problems.append(f"CTD {path.name}: not loaded, it is not depth-binned (run Bin Average)")
            continue
        in_header, in_name = CODE.search(c["station"]), CODE.search(path.stem)
        if in_header and in_name and in_header[0].lower() != in_name[0].lower():
            problems.append(f"CTD {path.name}: not loaded, its header says {in_header[0]} and its name says {in_name[0]}. Correct the one that is wrong")
            continue
        m = in_header or in_name
        if m:
            found, how = [x for x in casts if (x[1] or "").lower() == m[0].lower()], "code"
            why = f"no CTD cast in the log has the code {m[0]}" if not found else f"{len(found)} casts have the code {m[0]}"
        else:
            near = lambda x: abs((datetime.strptime(x[2], "%Y-%m-%d %H:%M:%S") - c["start"]).total_seconds()) <= MATCH_MIN * 60
            found, how = [x for x in casts if c["start"] and near(x)], "time"
            why = f"no cast code in the header, and {len(found)} logged casts within {MATCH_MIN} min of its start ({c['start']})"
        if len(found) != 1:
            problems.append(f"CTD {path.name}: not loaded, {why}. Put the cast code in the file name")
            continue
        key = (c["serial"], c["start"])
        if c["start"] and key in seen:
            problems.append(f"CTD {path.name}: not loaded, it is the same cast as {seen[key]}. Keep one of them")
            continue
        index = {}
        for col, _, _, names in CTD_COLS:
            for n in names:
                if n in c["names"]:
                    index[col] = c["names"].index(n)
                    break
        if "depth_m" not in index and "pressure_db" not in index:
            problems.append(f"CTD {path.name}: not loaded, it has neither depth nor pressure")
            continue
        used = {n for *_, names in CTD_COLS for n in names} | IGNORED
        unknown |= {n for n in c["names"] if n not in used}
        event, _, _, lat = found[0]
        rows = {}
        for r in c["data"]:
            row = {col: r[i] for col, i in index.items()}
            if "depth_m" not in index and row["pressure_db"] is not None:
                row["depth_m"] = round(depth_from_pressure(row["pressure_db"], lat if lat is not None else 60), 3)
            if row.get("depth_m") is not None:
                rows.setdefault(row["depth_m"], row)
        if len(rows) < len(c["data"]):
            problems.append(f"CTD {path.name}: {len(c['data']) - len(rows)} rows left out, their depth is missing or repeated (is it the downcast only?)")
        seen[key] = path.name
        db.execute("INSERT INTO ctd_files VALUES (?,?,?,?,?,?,?)", (path.name, event, how, c["station"] or None, str(c["start"]) if c["start"] else None, c["serial"], len(rows)))
        cols = [x[0] for x in CTD_COLS]
        db.executemany(f"INSERT INTO ctd_data VALUES ({', '.join('?' * (len(cols) + 2))})", [[path.name, event, *[r.get(k) for k in cols]] for r in rows.values()])
        if how == "time":
            problems.append(f"CTD {path.name}: matched by time only. Check that it is the right cast")
    if unknown:
        problems.append(f"CTD variables not loaded, not known to this script: {', '.join(sorted(unknown))}")
    for code, station in db.execute("SELECT event_code, station FROM events WHERE event_type = 'ctd' AND event_id NOT IN (SELECT event_id FROM ctd_files) ORDER BY time_utc"):
        problems.append(f"CTD cast {code} ({station or 'no station'}): no CTD file yet")


def load_nutrients(db, folder, problems):
    ids = {r[0].lower(): r[0] for r in db.execute("SELECT sample_id FROM samples")}
    for path in sorted(folder.glob("*.csv")):
        with open(path, encoding="utf-8-sig", errors="replace", newline="") as f:
            table = csv.DictReader(f)
            head = {(h or "").strip().lower(): h for h in table.fieldnames or []}
            if "sample_id" not in head:
                problems.append(f"Nutrients {path.name}: not loaded, it has no sample_id column")
                continue
            long = {"analyte", "value"} <= set(head)
            wide = [(ANALYTES[h], head[h]) for h in head if h in ANALYTES]
            if not long and not wide:
                problems.append(f"Nutrients {path.name}: not loaded, no column is named {', '.join(sorted(set(ANALYTES.values())))}")
                continue
            for n, r in enumerate(table, 2):
                typed = (r[head["sample_id"]] or "").strip()
                if not any((v or "").strip() for v in r.values() if isinstance(v, str)):
                    continue
                if typed.lower() not in ids:
                    problems.append(f"Nutrients {path.name} row {n}: not loaded, sample \"{typed}\" is not in the log")
                    continue
                unit = (r[head["unit"]] or "").strip() if "unit" in head else ""
                name = (r[head["analyte"]] or "").strip() if long else ""
                for analyte, text in [(ANALYTES.get(name.lower(), name), r[head["value"]])] if long else [(a, r[h]) for a, h in wide]:
                    text = (text or "").strip()
                    if text in ("", "NA"):
                        continue
                    v = number(text)
                    if not analyte:
                        problems.append(f"Nutrients {path.name} row {n}: no analyte is named, not loaded")
                        continue
                    if v is None and not re.match(r"^[<>]\s*(\d+\.?\d*|\.\d+)$", text):
                        problems.append(f"Nutrients {path.name} row {n}: {analyte} \"{text}\" is not a number, not loaded")
                        continue
                    try:
                        db.execute("INSERT INTO nutrients VALUES (?,?,?,?,?,?)", (ids[typed.lower()], analyte, v, None if v is not None else text, unit or None, path.name))
                    except sqlite3.IntegrityError:
                        problems.append(f"Nutrients {path.name} row {n}: {analyte} for {typed} was already given; the first is kept")


def main():
    if len(sys.argv) != 2 or sys.argv[1] in ("-h", "--help"):
        sys.exit(__doc__)
    root = Path(sys.argv[1])
    for d in ("log", "ctd", "nutrients"):
        (root / d).mkdir(parents=True, exist_ok=True)
    tmp, problems = root / "winter.sqlite.new", []
    tmp.unlink(missing_ok=True)
    db = sqlite3.connect(tmp)
    try:
        db.executescript(SCHEMA)
        # links are checked when all rows are in: an event may come before the one it points to
        db.execute("PRAGMA foreign_keys = ON")
        db.execute("BEGIN")
        db.execute("PRAGMA defer_foreign_keys = ON")
        source = load_log(db, root / "log", problems)
        load_ctd(db, root / "ctd", problems)
        load_nutrients(db, root / "nutrients", problems)
        db.executemany("INSERT INTO data_dictionary VALUES (?,?,'column',?,?)", DICTIONARY)
        db.commit()
        broken = db.execute("PRAGMA foreign_key_check").fetchall()
        if broken:
            sys.exit(f"Rows that point to nothing: {broken[:5]}")
        out = root / "tables"
        out.mkdir(exist_ok=True)
        names = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY rowid")]
        print(f"From {source}")
        for t in names:
            cur = db.execute(f"SELECT * FROM {t}")
            rows = cur.fetchall()
            with open(out / f"{t}.csv", "w", encoding="utf-8", newline="") as f:
                w = csv.writer(f)
                w.writerow([c[0] for c in cur.description])
                w.writerows(rows)
            print(f"  {t:16} {len(rows):7} rows")
    except BaseException:
        db.close()
        tmp.unlink(missing_ok=True)
        raise
    db.close()
    os.replace(tmp, root / "winter.sqlite")
    (root / "problems.txt").write_text("\n".join(problems) + "\n" if problems else "None\n", encoding="utf-8")
    print(f"Wrote {root / 'winter.sqlite'} and {out}")
    if problems:
        print(f"\nTo check ({len(problems)}, also in problems.txt):\n  " + "\n  ".join(problems))


if __name__ == "__main__":
    main()
