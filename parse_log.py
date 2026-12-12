import struct, sys

def parse(path):
    data = open(path, 'rb').read()
    out = []
    at = 0
    while at + 12 <= len(data):
        (length,) = struct.unpack_from('>I', data, at)
        payload = data[at+12:at+12+length]
        if len(payload) < length:
            break
        at += 12 + length
        if not payload:
            continue
        kind = payload[0]
        pos = [1]
        def take(n):
            nonlocal pos
            b = payload[pos[0]:pos[0]+n]; pos[0] += n; return b
        def u64():
            return struct.unpack('>Q', take(8))[0]
        def u32():
            return struct.unpack('>I', take(4))[0]
        def pbytes():
            n = u64(); return take(n)
        try:
            if kind == 2:  # entry
                device = pbytes().decode()
                inc = u32()
                seq = u64()
                prev = take(32).hex()[:8]
                vpath = pbytes().decode()
                npar = u64()
                parents = [take(32).hex()[:8] for _ in range(npar)]
                ckind = payload[pos[0]]; pos[0] += 1
                if ckind == 1:
                    content = pbytes()
                    desc = f"content[{len(content)}] {content[:40]!r}"
                elif ckind == 2:
                    desc = f"dropped digest={take(32).hex()[:12]}"
                else:
                    desc = "deletion"
                out.append((device[:6], inc, seq, vpath, parents, ckind, desc, prev))
            elif kind == 3:
                out.append(('CHECKPOINT',))
            elif kind == 1:
                out.append(('op',))
        except Exception as e:
            out.append(('ERR', str(e)))
            break
    return out

for label in sys.argv[1:]:
    recs = parse(label)
    print(f"== {label}: {len(recs)} records")
    ck = [r for r in recs if r[0] == 'CHECKPOINT']
    print(f"   checkpoints: {len(ck)}")
    n19 = [r for r in recs if len(r) > 3 and isinstance(r[3], str) and 'N19' in r[3]]
    for r in n19:
        print("  ", r)
    # last entry per author (frontier)
    last = {}
    for r in recs:
        if len(r) > 2 and isinstance(r[2], int):
            last[r[0]] = r[2]
    print("   last seq per author-prefix:", last)
