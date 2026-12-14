"""Independent tiny TIFF fixtures: TIFF 6.0 little endian + OGC GeoTIFF keys.

4x4 Float32 cell values are 100*row+column (metres); one void at [1,1].
Grid northwest corner: -97, 35; cell sizes: 0.001 longitude/latitude degrees.
Uses only Python's standard library, deliberately independent of geotiff.js.
"""
import struct
import zlib
from pathlib import Path


def fixture(name, compression=1, raster_type=1, horizontal=4326, vertical=5703,
            units=9001, tie_i=0, nodata="-9999", width=4):
    values = [float(100*r+c) if (r,c)!=(1,1) else float(nodata) for r in range(4) for c in range(4)]
    raw = struct.pack('<16f', *values)
    pixels = zlib.compress(raw) if compression == 8 else raw
    geo_keys = [1024,0,1,2, 1025,0,1,raster_type, 2048,0,1,horizontal, 2054,0,1,9102,
                4096,0,1,vertical, 4099,0,1,units]
    # tag -> (type, packed bytes, element count)
    tags = {}
    def shorts(tag, *values): tags[tag] = (3, struct.pack('<'+'H'*len(values), *values), len(values))
    def longs(tag, *values): tags[tag] = (4, struct.pack('<'+'I'*len(values), *values), len(values))
    def doubles(tag, *values): tags[tag] = (12, struct.pack('<'+'d'*len(values), *values), len(values))
    longs(256,width); longs(257,4); shorts(258,32); shorts(259,compression); shorts(262,1)
    longs(273,0); shorts(277,1); longs(278,4); longs(279,len(pixels)); shorts(339,3)
    doubles(33550,0.001,0.001,0)
    doubles(33922,tie_i,0,0,-97+tie_i*0.001,35,0)
    shorts(34735,1,1,0,6,*geo_keys)
    nd=(nodata+'\0').encode('ascii'); tags[42113]=(2,nd,len(nd))
    offset = 8 + 2 + len(tags)*12 + 4
    extra = bytearray()
    entries = []
    for tag,(kind,body,count) in sorted(tags.items()):
        if len(body)>4:
            val=struct.pack('<I',offset+len(extra));extra.extend(body)
        else: val=body.ljust(4,b'\0')
        entries.append([tag,struct.pack('<HHI',tag,kind,count)+val])
    pixels_offset=offset+len(extra)
    for entry in entries:
        if entry[0]==273: entry[1]=struct.pack('<HHII',273,4,1,pixels_offset)
    output=b'II'+struct.pack('<HIH',42,8,len(tags))+b''.join(e[1] for e in entries)+struct.pack('<I',0)+extra+pixels
    Path(__file__).with_name(name+'.tif').write_bytes(output)

fixture('geographic-area')
fixture('geographic-deflate',compression=8)
fixture('geographic-point',raster_type=2)
fixture('geographic-shifted-tiepoint',tie_i=2)
fixture('geographic-nan-void',nodata='nan')
fixture('geographic-fractional-void',nodata='-9999.1')
fixture('nad83',horizontal=4269)
fixture('unknown-vertical',vertical=32767)
fixture('feet',units=9002)
fixture('oversized',width=2**24)
