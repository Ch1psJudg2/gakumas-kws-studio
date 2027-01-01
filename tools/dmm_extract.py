"""Read-only DMM PC Gakumas scanner & optional 2D background exporter.
Never writes anything inside the user's game installation directory.
"""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import sys


def varint(data, pos):
    value = shift = 0
    while True:
        if pos >= len(data):
            raise ValueError('truncated varint')
        b = data[pos]
        pos += 1
        value |= (b & 127) << shift
        if b < 128:
            return value, pos
        shift += 7
        if shift > 70:
            raise ValueError('invalid varint')


def fields(data):
    pos = 0
    while pos < len(data):
        tag, pos = varint(data, pos)
        number, wire = tag >> 3, tag & 7
        if not number:
            raise ValueError('invalid field number')
        if wire == 0:
            value, pos = varint(data, pos)
        elif wire == 2:
            n, pos = varint(data, pos)
            if pos + n > len(data):
                raise ValueError('truncated field')
            value = data[pos:pos + n]
            pos += n
        elif wire in (1, 5):
            n = 8 if wire == 1 else 4
            if pos + n > len(data):
                raise ValueError('truncated fixed field')
            value = data[pos:pos + n]
            pos += n
        else:
            raise ValueError(f'unsupported wire type {wire}')
        yield number, wire, value


def parse_record(data):
    result = {}
    for n, wire, value in fields(data):
        if n == 1 and wire == 0:
            result['id'] = value
        elif n in (2, 3, 10, 11) and wire == 2:
            key = {2: 'filepath', 3: 'name', 10: 'md5', 11: 'objectName'}[n]
            result[key] = value.decode('utf-8', errors='replace')
    return result


def mask(name):
    raw = name.encode('ascii')
    key = bytearray(len(raw) * 2)
    for i, b in enumerate(raw):
        key[2 * i] = b
        key[-1 - 2 * i] = (~b) & 255
    v = 0x9b
    for b in key:
        v = ((v & 1) << 7 | v >> 1) ^ b
    return bytes(b ^ v for b in key)


def unmask_header(data, name):
    out = bytearray(data)
    key = mask(name)
    for i in range(min(256, len(out))):
        out[i] ^= key[i % len(key)]
    return bytes(out)


def scan_game(game_dir: Path):
    try:
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    except ImportError:
        return {
            'ok': False,
            'error': '缺少 Python 依赖 cryptography。请在终端运行: pip install cryptography UnityPy Pillow',
            'missingDeps': ['cryptography'],
        }

    manifests = list((game_dir / 'octo' / 'pdb').rglob('octocacheevai'))
    if not manifests:
        return {
            'ok': False,
            'error': f'在 "{game_dir}" 下未找到 octo/pdb/**/octocacheevai，请确认指向的是 DMM 版《学园偶像大师》安装根目录（含 gakumas.exe）。',
        }

    raw = manifests[0].read_bytes()
    key = hashlib.md5(b'1nuv9td1bw1udefk').digest()
    iv = hashlib.md5(b'LvAUtf+tnz').digest()
    dec = Cipher(algorithms.AES(key), modes.CBC(iv)).decryptor()
    plain = dec.update(raw[1:]) + dec.finalize()
    pad = plain[-1]
    if not 1 <= pad <= 16 or plain[-pad:] != bytes([pad]) * pad:
        return {'ok': False, 'error': '游戏清单校验失败（padding 异常）'}
    plain = plain[:-pad]
    if plain[:16] != hashlib.md5(plain[16:]).digest():
        return {'ok': False, 'error': '游戏清单 MD5 校验不匹配'}

    sources = defaultdict(list)
    for base, kind in [(game_dir / 'octo' / 'v1', 'cache'), (game_dir / 'gakumas_Data' / 'Octo', 'builtin')]:
        if not base.exists():
            continue
        for p in base.rglob('*'):
            if p.is_file() and p.name != '.meta':
                sources[(kind, p.name)].append(str(p))

    records = []
    counts = Counter()
    bg_items = []
    bgm_items = []
    sfx_items = []

    for n, wire, val in fields(plain[16:]):
        if n not in (2, 4) or wire != 2:
            continue
        obj = parse_record(val)
        name = obj.get('name', '')
        paths = sources.get(('cache', obj.get('md5', '')), [])
        if not paths and 'id' in obj:
            k = (('A' if n == 2 else 'R') + str(obj['id'])).encode('ascii').hex().upper()
            paths = sources.get(('builtin', k), [])
        if not paths:
            continue
        obj['localPath'] = paths[0]
        records.append(obj)
        if name.startswith('img_general_adv_background') or name.startswith('env_2d_adv_'):
            counts['backgrounds2d'] += 1
            bg_items.append({'name': name, 'path': paths[0], 'md5': obj.get('md5', '')})
        elif name.startswith('sud_bgm_'):
            counts['bgm'] += 1
            bgm_items.append({'name': name, 'path': paths[0]})
        elif name.startswith('sud_se_'):
            counts['sfx'] += 1
            sfx_items.append({'name': name, 'path': paths[0]})
        elif name.startswith('mdl_chr_'):
            counts['models3d'] += 1
        elif name.startswith('mot_'):
            counts['motions'] += 1

    has_unitypy = True
    try:
        import UnityPy  # noqa: F401
    except ImportError:
        has_unitypy = False

    return {
        'ok': True,
        'gameDir': str(game_dir),
        'manifest': str(manifests[0]),
        'hasUnityPy': has_unitypy,
        'counts': dict(counts),
        'samples': {
            'backgrounds2d': bg_items[:40],
            'bgm': bgm_items[:30],
            'sfx': sfx_items[:30],
        },
        'allBackgrounds2d': bg_items,
    }


def extract_2d_backgrounds(game_dir: Path, out_dir: Path, limit: int = 30):
    scan = scan_game(game_dir)
    if not scan.get('ok'):
        return scan
    try:
        import UnityPy
    except ImportError:
        return {
            'ok': False,
            'error': '导出游戏 2D 背景需要安装 UnityPy 和 Pillow：pip install UnityPy Pillow',
        }

    out_dir.mkdir(parents=True, exist_ok=True)
    exported = []
    skipped = 0
    for item in scan.get('allBackgrounds2d', [])[:limit]:
        name = item['name']
        target = out_dir / f'{name}.png'
        if target.exists():
            skipped += 1
            exported.append(target.name)
            continue
        try:
            raw = Path(item['path']).read_bytes()
            data = unmask_header(raw, name)
            env = UnityPy.load(data)
            saved = False
            for obj in env.objects:
                if obj.type.name == 'Texture2D':
                    tex = obj.read()
                    img = tex.image
                    if img and img.width >= 640:
                        img.save(target, format='PNG')
                        exported.append(target.name)
                        saved = True
                        break
            if not saved:
                skipped += 1
        except Exception:
            skipped += 1
    return {
        'ok': True,
        'exportedCount': len(exported),
        'skipped': skipped,
        'outDir': str(out_dir),
        'files': exported,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('action', choices=['scan', 'extract-bg'])
    ap.add_argument('--game', required=True, type=Path)
    ap.add_argument('--out', type=Path)
    ap.add_argument('--limit', type=int, default=30)
    args = ap.parse_args()

    game = args.game.resolve()
    if not game.is_dir():
        print(json.dumps({'ok': False, 'error': f'目录不存在: {game}'}, ensure_ascii=False))
        return

    if args.action == 'scan':
        res = scan_game(game)
        res.pop('allBackgrounds2d', None)
        print(json.dumps(res, ensure_ascii=False))
    elif args.action == 'extract-bg':
        if not args.out:
            print(json.dumps({'ok': False, 'error': '缺少 --out 输出目录'}, ensure_ascii=False))
            return
        out = args.out.resolve()
        if out == game or game in out.parents:
            print(json.dumps({'ok': False, 'error': '安全限制：禁止写入游戏安装目录'}, ensure_ascii=False))
            return
        res = extract_2d_backgrounds(game, out, limit=args.limit)
        print(json.dumps(res, ensure_ascii=False))


if __name__ == '__main__':
    main()
