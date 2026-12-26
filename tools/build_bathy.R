# Build data/bathy.bin, the 50 m bathymetry grid used by js/bathy.js
#   Rscript tools/build_bathy.R      (from the winter_app folder), then node tools/release.js
#
# Source: COOK INLET/GIS/layers/bath/CI_bath.tif (50 m, Alaska Albers, depth in meters,
# positive down). Cropped to the survey area and put on a Web Mercator grid whose
# cells are 100 projected meters, which is 50 m on the ground at 60 N.
#
# File: 40-byte header (little endian): "BTH1", int32 ncol, int32 nrow, int32 spare,
#   float64 xmin, ymax, cell size (EPSG:3857 meters). Then a zlib stream: depths in
#   decimeters as int16 (-32768 = no data), row by row from the north, each stored as the
#   difference from the cell to its left (mod 65536), all high bytes and then all low bytes.
suppressMessages(library(terra))
src <- "G:/Yumi/PROJECTS/COOK INLET/GIS/layers/bath/CI_bath.tif"
area <- ext(-153.6, -151.0, 59.3, 60.6)          # lon, lat: Homer to Chinitna, and a margin
res_m <- 100

r <- rast(src)
box <- as.polygons(area, crs = "EPSG:4326")
m <- ext(project(box, "EPSG:3857"))
m <- ext(floor(m$xmin / res_m) * res_m, ceiling(m$xmax / res_m) * res_m, floor(m$ymin / res_m) * res_m, ceiling(m$ymax / res_m) * res_m)
near <- crop(r, ext(project(densify(box, 10000), crs(r))) + 1000)
g <- project(near, rast(m, resolution = res_m, crs = "EPSG:3857"), method = "bilinear")

v <- as.integer(round(values(g, mat = FALSE) * 10))
v[is.na(v)] <- -32768L
mat <- matrix(v, nrow = ncol(g))                 # one column per grid row
d <- (mat - rbind(0L, mat[-nrow(mat), , drop = FALSE])) %% 65536L
body <- memCompress(c(as.raw(d %/% 256L), as.raw(d %% 256L)), "gzip")   # R's "gzip" is a zlib stream

con <- file("data/bathy.bin", "wb")
writeBin(charToRaw("BTH1"), con)
writeBin(as.integer(c(ncol(g), nrow(g), 0)), con, size = 4, endian = "little")
writeBin(c(m$xmin, m$ymax, res_m), con, size = 8, endian = "little")
writeBin(body, con)
close(con)
cat(sprintf("data/bathy.bin: %d x %d cells, %.0f%% with depths, %.1f to %.1f m, %.1f MB\n", ncol(g), nrow(g),
            100 * mean(v > -32768L), min(v[v > -32768L]) / 10, max(v) / 10, file.size("data/bathy.bin") / 1e6))
