# Packs the shading bytes of all five ships into one file per detail level: count, then (ship, length, bytes) padded to 4
import struct, os
A = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../assets/')
for d in (2, 1):
    b = struct.pack('<I', 5)
    for k, s in enumerate(('carrier', 'dreadnought', 'cruiser', 'submarine', 'destroyer')):
        a = open(f'shade_{d}_{s}.u8', 'rb').read(); b += struct.pack('<II', k, len(a)) + a + b'\0' * (4 - len(a) % 4)
    open(f'{A}shade-{d}.bin', 'wb').write(b); print(f'shade-{d}.bin', len(b) // 1024, 'KB')
