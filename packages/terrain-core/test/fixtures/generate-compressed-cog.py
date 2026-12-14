"""Independent Python zlib fixtures: valid predictor2/3, and a declared-tile bomb."""
import struct
import zlib
from pathlib import Path

root = Path(__file__).parent
base = (root / 'browser-cog.tif').read_bytes()

def fixture(name, predictor, sample_format, payload):
    tags = {}
    count = struct.unpack_from('<H', base, 8)[0]
    for i in range(count):
        pos = 10 + 12*i
        tag, kind, n = struct.unpack_from('<HHI', base, pos)
        size = {3:2, 4:4, 12:8}[kind]*n
        offset = struct.unpack_from('<I', base, pos+8)[0] if size > 4 else pos+8
        tags[tag] = (kind, n, base[offset:offset+size])
    tags[259] = (3, 1, struct.pack('<H', 8))
    tags[317] = (3, 1, struct.pack('<H', predictor))
    tags[339] = (3, 1, struct.pack('<H', sample_format))
    blocks = [zlib.compress(payload(tile)) for tile in range(2)]
    tags[325] = (4, 2, struct.pack('<II', *map(len, blocks)))
    extra = bytearray(); entries = []; offset = 8+2+len(tags)*12+4
    for tag, (kind, n, body) in sorted(tags.items()):
        value = struct.pack('<I', offset+len(extra)) if len(body)>4 else body.ljust(4,b'\0')
        if len(body)>4: extra.extend(body)
        entries.append(struct.pack('<HHI',tag,kind,n)+value)
    meta = b'II'+struct.pack('<HIH',42,8,len(tags))+b''.join(entries)+struct.pack('<I',0)+extra
    result = bytearray(131072);result[:len(meta)] = meta
    for offset, block in zip((65536,98304), blocks): result[offset:offset+len(block)] = block
    (root/name).write_bytes(result)

def integer_predictor(tile):
    result = bytearray()
    for row in range(16):
        values = [1500+tile*16+col+100*row for col in range(16)]
        result += struct.pack('<16I', values[0], *[values[i]-values[i-1] for i in range(1,16)])
    return result

def float_predictor(tile):
    result = bytearray()
    for row in range(16):
        raw = struct.pack('<16f', *[1500+tile*16+col+100*row for col in range(16)])
        shuffled = bytearray(raw[col*4+byte] for byte in (3,2,1,0) for col in range(16))
        result += bytes([shuffled[0]]+[(shuffled[i]-shuffled[i-1])%256 for i in range(1,len(shuffled))])
    return result

fixture('deflate-predictor2.tif',2,1,integer_predictor)
fixture('deflate-predictor3.tif',3,3,float_predictor)
# The TIFF declares 1 KiB tiles but the first chunk would expand to 8 MiB.
fixture('deflate-bomb.tif',1,3,lambda tile: bytes(8*1024*1024))
