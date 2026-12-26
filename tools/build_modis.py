"""Build data/modis_land.jpg, the satellite picture shown on land.
   python tools/build_modis.py   (from the winter_app folder; needs internet), then node tools/release.js

NASA MODIS Terra corrected reflectance (true color) from NASA GIBS, free to use. 2023-03-11 was picked
from 620 days (5 Feb - 7 Apr, 2017-2026): no cloud, full snow cover, little drift ice, low sun on the ridges.
The bounds below must match MODIS in js/chart.js."""
import io, math, urllib.request
from PIL import Image

DATE = '2023-03-11'
W, S, E, N = -155.0, 58.6, -149.0, 61.7
R = 6378137.0
mx = lambda lon: math.radians(lon) * R
my = lambda lat: math.asinh(math.tan(math.radians(lat))) * R
x0, x1, y0, y1 = mx(W), mx(E), my(S), my(N)
w, h = round((x1 - x0) / 300), round((y1 - y0) / 300)      # 300 projected meters, about 150 m on the ground
url = ('https://gibs.earthdata.nasa.gov/wms/epsg3857/best/wms.cgi?service=WMS&version=1.1.1&request=GetMap'
       '&layers=MODIS_Terra_CorrectedReflectance_TrueColor&styles=&srs=EPSG:3857&format=image/png'
       f'&width={w}&height={h}&bbox={x0},{y0},{x1},{y1}&time={DATE}')
im = Image.open(io.BytesIO(urllib.request.urlopen(url, timeout=90).read())).convert('RGB')
assert im.size == (w, h), im.size
# Sunlit snow is nearly pure white: darken the light tones so ridges and valleys show
im = im.point([round(255 * (v / 255) ** 1.7 * 0.96) for v in range(256)] * 3)
im.save('data/modis_land.jpg', quality=85, optimize=True, progressive=True)
print(f'data/modis_land.jpg: {w} x {h}, {DATE}')
