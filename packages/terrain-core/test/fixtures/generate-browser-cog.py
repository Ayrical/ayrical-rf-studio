"""Independent tiled TIFF/GeoTIFF fixture for browser R2 byte-range proof.

32x16 Float32 cells, 16x16 uncompressed tiles, WGS84/NAVD88 metre keys.
Elevation = 1500 + column + 100*row; northwest corner (-97,35), 0.001 degree cells.
Metadata and the two tiles occupy separate 16KiB range blocks. Padding is deliberate:
a range acquisition must not need the full file. No overviews or void interpolation.
"""
import struct
from pathlib import Path

tags = {}
def shorts(tag,*values): tags[tag]=(3,len(values),struct.pack('<'+'H'*len(values),*values))
def longs(tag,*values): tags[tag]=(4,len(values),struct.pack('<'+'I'*len(values),*values))
def doubles(tag,*values): tags[tag]=(12,len(values),struct.pack('<'+'d'*len(values),*values))
longs(256,32);longs(257,16);shorts(258,32);shorts(259,1);shorts(262,1);shorts(277,1)
longs(322,16);longs(323,16);longs(324,65536,98304);longs(325,1024,1024);shorts(339,3)
doubles(33550,.001,.001,0);doubles(33922,0,0,0,-97,35,0)
keys=[1024,0,1,2,1025,0,1,1,2048,0,1,4326,2054,0,1,9102,4096,0,1,5703,4099,0,1,9001]
shorts(34735,1,1,0,6,*keys)
extra=bytearray(); entries=[];offset=8+2+len(tags)*12+4
for tag,(kind,count,body) in sorted(tags.items()):
 value=struct.pack('<I',offset+len(extra)) if len(body)>4 else body.ljust(4,b'\0')
 if len(body)>4:extra.extend(body)
 entries.append(struct.pack('<HHI',tag,kind,count)+value)
metadata=b'II'+struct.pack('<HIH',42,8,len(tags))+b''.join(entries)+struct.pack('<I',0)+extra
output=bytearray(131072);output[:len(metadata)]=metadata
for tile,offset in enumerate((65536,98304)):
 values=[float(1500+tile*16+c+100*r) for r in range(16) for c in range(16)]
 output[offset:offset+1024]=struct.pack('<256f',*values)
Path(__file__).with_name('browser-cog.tif').write_bytes(output)
