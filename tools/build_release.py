# -*- coding: utf-8 -*-
"""
build_release.py —— 一键构建独立发布版 AutoJS6 工程（单文件 AES-128-CTR 加密 assets.pak + Rhino 安全混淆）
不影响原开发工程 QibushaAutoJS6，输出至独立目录 QibushaAutoJS6-Release。

用法：
  python tools/build_release.py [--no-obf] [--out D:\\...\\QibushaAutoJS6-Release]
"""
import argparse
import glob
import json
import os
import secrets
import shutil
import struct
import subprocess
import sys
import time
import zlib

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

SRC_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
DEFAULT_OUT = os.path.abspath(os.path.join(SRC_ROOT, '..', 'QibushaAutoJS6-Release'))

PAK_MAGIC = b'QBSK'
PAK_VERSION = 1


def aes_ctr_encrypt(key: bytes, nonce_prefix: bytes, entry_id: int, data: bytes) -> bytes:
    iv = nonce_prefix + struct.pack('<I', entry_id & 0xFFFFFFFF) + b'\x00\x00\x00\x00'
    cipher = Cipher(algorithms.AES(key), modes.CTR(iv))
    enc = cipher.encryptor()
    return enc.update(data) + enc.finalize()


def collect_referenced_templates(data_dir: str) -> set:
    refs = set()

    def walk(obj):
        if isinstance(obj, dict):
            for k, v in obj.items():
                if k in ('template', 'hand_template') and isinstance(v, str):
                    refs.add(v.replace('\\', '/'))
                else:
                    walk(v)
        elif isinstance(obj, list):
            for x in obj:
                walk(x)

    with open(os.path.join(data_dir, 'global_locators.json'), 'r', encoding='utf-8') as f:
        walk(json.load(f))
    for sp in glob.glob(os.path.join(data_dir, 'stages', '*.json')):
        with open(sp, 'r', encoding='utf-8') as f:
            walk(json.load(f))
    return refs


def collect_pack_files(data_dir: str):
    """返回 [(pak_key, abs_path, compress_flag), ...]"""
    items = []
    seen = set()

    def add(key: str, abs_path: str, compress: bool):
        key = key.replace('\\', '/')
        if key in seen:
            return
        if not os.path.isfile(abs_path):
            raise FileNotFoundError(f'Missing required asset: {key} -> {abs_path}')
        seen.add(key)
        items.append((key, abs_path, 1 if compress else 0))

    # 1) 核心元数据 JSON（zlib 压缩）
    for meta in ('global_locators.json', 'stage_index.json', 'digit_glyphs.json'):
        p = os.path.join(data_dir, meta)
        if os.path.isfile(p):
            add(meta, p, True)

    # 2) 全量分关 JSON（zlib 压缩）
    stage_files = sorted(glob.glob(os.path.join(data_dir, 'stages', '*.json')),
                         key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
    for sp in stage_files:
        add('stages/' + os.path.basename(sp), sp, True)

    # 3) 濒死/无 OCR 文字模板必备文件
    dying_p = os.path.join(data_dir, 'ui', 'dying_response.png')
    if os.path.isfile(dying_p):
        add('ui/dying_response.png', dying_p, False)

    text_tpl_dir = os.path.join(data_dir, 'ui', 'text_tpl')
    if os.path.isdir(text_tpl_dir):
        for dp, _, fns in os.walk(text_tpl_dir):
            for fn in sorted(fns):
                ap = os.path.join(dp, fn)
                rel = os.path.relpath(ap, data_dir).replace('\\', '/')
                add(rel, ap, fn.endswith('.json'))

    # 4) 所有被引用的模板图（剔除未引用的冗余孤儿文件）
    refs = collect_referenced_templates(data_dir)
    for rel in sorted(refs):
        ap = os.path.join(data_dir, rel.replace('/', os.sep))
        add(rel, ap, False)

    return items


def build_pak(data_dir: str, out_pak_path: str, key: bytes):
    t0 = time.time()
    items = collect_pack_files(data_dir)
    nonce_prefix = secrets.token_bytes(8)

    os.makedirs(os.path.dirname(out_pak_path), exist_ok=True)
    index_map = {}
    ui_base_map = {}
    raw_total = 0
    stored_total = 0

    with open(out_pak_path, 'wb') as out:
        # 预留 32 字节头
        out.write(b'\x00' * 32)
        for entry_id, (key_name, abs_path, cflag) in enumerate(items):
            with open(abs_path, 'rb') as rf:
                raw = rf.read()
            raw_total += len(raw)
            payload = zlib.compress(raw, level=6) if cflag == 1 else raw
            enc = aes_ctr_encrypt(key, nonce_prefix, entry_id, payload)
            off = out.tell()
            out.write(enc)
            stored_total += len(enc)
            index_map[key_name] = [off, len(enc), cflag, entry_id]
            if key_name.startswith('ui/') and key_name.count('/') >= 2:
                base = key_name.rsplit('/', 1)[-1]
                if ('ui/' + base) not in index_map and base not in ui_base_map:
                    ui_base_map[base] = key_name

        idx_raw = json.dumps({'m': index_map, 'b': ui_base_map}, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        idx_comp = zlib.compress(idx_raw, level=6)
        idx_enc = aes_ctr_encrypt(key, nonce_prefix, 0xFFFFFFFF, idx_comp)
        idx_off = out.tell()
        out.write(idx_enc)

        # 回写 32 字节文件头
        out.seek(0)
        hdr = struct.pack('<4sI8sQII', PAK_MAGIC, PAK_VERSION, nonce_prefix, idx_off, len(idx_enc), len(items))
        assert len(hdr) == 32
        out.write(hdr)

    elapsed = time.time() - t0
    final_sz = os.path.getsize(out_pak_path)
    print(f'[pak] Packed {len(items)} files -> {out_pak_path}')
    print(f'[pak] Raw: {raw_total/1048576:.2f} MB -> Pak: {final_sz/1048576:.2f} MB (index={len(idx_enc)/1024:.1f} KB) in {elapsed:.2f}s')
    return len(items), final_sz


def generate_pak_js(key: bytes) -> str:
    """生成 engine/pak.js，内嵌动态还原的 16 字节 AES-128 密钥（不留明文）"""
    mask = secrets.token_bytes(16)
    salt = secrets.randbelow(200) + 23
    xored = [(key[i] ^ mask[i] ^ ((salt + i * 17) & 0xFF)) for i in range(16)]
    mask_arr = list(mask)

    return f'''// -*- coding: utf-8 -*-
// pak.js —— 单文件 AES-128-CTR + zlib 内存直读引擎（免解压落盘，线程安全）

var RandomAccessFile = java.io.RandomAccessFile;
var Cipher = javax.crypto.Cipher;
var SecretKeySpec = javax.crypto.spec.SecretKeySpec;
var IvParameterSpec = javax.crypto.spec.IvParameterSpec;
var ByteArrayInputStream = java.io.ByteArrayInputStream;
var ByteArrayOutputStream = java.io.ByteArrayOutputStream;
var InflaterInputStream = java.util.zip.InflaterInputStream;
var BufferedReader = java.io.BufferedReader;
var InputStreamReader = java.io.InputStreamReader;
var ReentrantLock = java.util.concurrent.locks.ReentrantLock;
var BitmapFactory = android.graphics.BitmapFactory;
var JString = java.lang.String;

var _M1 = {json.dumps(xored)};
var _M2 = {json.dumps(mask_arr)};
var _S0 = {salt};

function _toSignedByte(v) {{
    v = v & 0xff;
    return v > 127 ? (v - 256) : v;
}}

function _deriveKeySpec() {{
    var kb = util.java.array('byte', 16);
    for (var i = 0; i < 16; i++) {{
        var v = (_M1[i] ^ _M2[i] ^ ((_S0 + i * 17) & 0xff)) & 0xff;
        kb[i] = _toSignedByte(v);
    }}
    return new SecretKeySpec(kb, 'AES');
}}

function _readU32LE(b, off) {{
    return ((b[off] & 0xff) |
            ((b[off + 1] & 0xff) << 8) |
            ((b[off + 2] & 0xff) << 16) |
            ((b[off + 3] & 0xff) << 24)) >>> 0;
}}

function _readU64LE(b, off) {{
    var lo = _readU32LE(b, off);
    var hi = _readU32LE(b, off + 4);
    return hi * 4294967296 + lo;
}}

function _buildIv(noncePrefix, entryId) {{
    var iv = util.java.array('byte', 16);
    for (var i = 0; i < 8; i++) iv[i] = noncePrefix[i];
    iv[8] = _toSignedByte(entryId & 0xff);
    iv[9] = _toSignedByte((entryId >>> 8) & 0xff);
    iv[10] = _toSignedByte((entryId >>> 16) & 0xff);
    iv[11] = _toSignedByte((entryId >>> 24) & 0xff);
    iv[12] = 0; iv[13] = 0; iv[14] = 0; iv[15] = 0;
    return iv;
}}

function _inflate(data) {{
    var bais = new ByteArrayInputStream(data);
    var iis = new InflaterInputStream(bais);
    var baos = new ByteArrayOutputStream(Math.max(512, data.length * 4));
    var buf = util.java.array('byte', 8192);
    try {{
        var n;
        while ((n = iis.read(buf, 0, 8192)) !== -1) {{
            baos.write(buf, 0, n);
        }}
        return baos.toByteArray();
    }} finally {{
        try {{ iis.close(); }} catch (e1) {{}}
        try {{ bais.close(); }} catch (e2) {{}}
    }}
}}

function PakReader(pakPath) {{
    this.pakPath = pakPath;
    this._lock = new ReentrantLock();
    this._keySpec = _deriveKeySpec();
    this._raf = new RandomAccessFile(pakPath, 'r');
    this._map = {{}};
    this._uiBase = {{}};
    this._entryCount = 0;

    var hdr = util.java.array('byte', 32);
    this._raf.readFully(hdr);
    if ((hdr[0] & 0xff) !== 0x51 || (hdr[1] & 0xff) !== 0x42 ||
        (hdr[2] & 0xff) !== 0x53 || (hdr[3] & 0xff) !== 0x4b) {{
        throw new Error('无效数据包魔数: ' + pakPath);
    }}
    var ver = _readU32LE(hdr, 4);
    if (ver !== 1) throw new Error('不支持的数据包版本: ' + ver);
    this._nonce = util.java.array('byte', 8);
    for (var i = 0; i < 8; i++) this._nonce[i] = hdr[8 + i];
    var idxOff = _readU64LE(hdr, 16);
    var idxLen = _readU32LE(hdr, 24);
    this._entryCount = _readU32LE(hdr, 28);

    var idxEnc = util.java.array('byte', idxLen);
    this._raf.seek(idxOff);
    this._raf.readFully(idxEnc);

    var c = Cipher.getInstance('AES/CTR/NoPadding');
    c.init(Cipher.DECRYPT_MODE, this._keySpec, new IvParameterSpec(_buildIv(this._nonce, 0xFFFFFFFF)));
    var idxPlain = _inflate(c.doFinal(idxEnc));
    var parsed = JSON.parse(String(new JString(idxPlain, 'UTF-8')));
    this._map = parsed.m || {{}};
    this._uiBase = parsed.b || {{}};
}}

PakReader.prototype.resolveUiKey = function (rel) {{
    if (!rel) return null;
    var k = String(rel).replace(/\\\\/g, '/');
    if (k.indexOf('ui/') !== 0) k = 'ui/' + k;
    if (this._map[k]) return k;
    var slash = k.lastIndexOf('/');
    if (slash >= 0) {{
        var base = k.substring(slash + 1);
        if (this._map['ui/' + base]) return 'ui/' + base;
        if (this._uiBase[base]) return this._uiBase[base];
    }}
    return null;
}};

PakReader.prototype.has = function (key) {{
    return !!this._map[key];
}};

PakReader.prototype.hasUi = function (rel) {{
    return !!this.resolveUiKey(rel);
}};

PakReader.prototype.readBytes = function (key) {{
    var meta = this._map[key];
    if (!meta) throw new Error('数据包内缺少条目: ' + key);
    var enc = util.java.array('byte', meta[1]);
    this._lock.lock();
    try {{
        this._raf.seek(meta[0]);
        this._raf.readFully(enc);
    }} finally {{
        this._lock.unlock();
    }}
    var c = Cipher.getInstance('AES/CTR/NoPadding');
    c.init(Cipher.DECRYPT_MODE, this._keySpec, new IvParameterSpec(_buildIv(this._nonce, meta[3])));
    var plain = c.doFinal(enc);
    return meta[2] === 1 ? _inflate(plain) : plain;
}};

PakReader.prototype.readText = function (key) {{
    var bytes = this.readBytes(key);
    return String(new JString(bytes, 'UTF-8'));
}};

PakReader.prototype.readJson = function (key) {{
    return JSON.parse(this.readText(key));
}};

PakReader.prototype.decodeUiBitmap = function (rel) {{
    var k = this.resolveUiKey(rel);
    if (!k) return null;
    var bytes = this.readBytes(k);
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
}};

PakReader.prototype.close = function () {{
    this._lock.lock();
    try {{
        if (this._raf) this._raf.close();
        this._raf = null;
    }} catch (e) {{
    }} finally {{
        this._lock.unlock();
    }}
}};

var _pakCache = {{}};

function _normDataDir(dir) {{
    if (!dir) return '';
    var d = String(dir).replace(/\\\\/g, '/');
    if (d.charAt(d.length - 1) !== '/') d += '/';
    return d;
}}

function getPakForDataDir(dataDir) {{
    var d = _normDataDir(dataDir);
    if (!d) return null;
    if (_pakCache[d] !== undefined) return _pakCache[d];
    var p = d + 'assets.pak';
    if (files.exists(p)) {{
        _pakCache[d] = new PakReader(p);
    }} else {{
        _pakCache[d] = null;
    }}
    return _pakCache[d];
}}

function getPakForUiDir(uiDir) {{
    var u = _normDataDir(uiDir);
    if (!u) return null;
    var d = u;
    if (d.length >= 3 && d.substring(d.length - 3) === 'ui/') {{
        d = d.substring(0, d.length - 3);
    }}
    return getPakForDataDir(d);
}}

module.exports = {{
    PakReader: PakReader,
    getPakForDataDir: getPakForDataDir,
    getPakForUiDir: getPakForUiDir
}};
'''


def patch_data_js(src: str) -> str:
    return '''// -*- coding: utf-8 -*-
// data.js —— 轻量级关卡数据加载器（优先从加密单包 assets.pak 内存直读，自动回退散文件）

var pakMod = require('./pak.js');

function findDataDir() {
    var candidates = [
        files.cwd() + '/data/',
        '/sdcard/脚本/七步杀-发布版/data/',
        '/sdcard/脚本/七步杀/data/',
        '/sdcard/七步杀/data/'
    ];
    for (var i = 0; i < candidates.length; i++) {
        if (files.exists(candidates[i] + 'assets.pak') ||
            files.exists(candidates[i] + 'global_locators.json')) {
            return candidates[i];
        }
    }
    return candidates[0];
}

function readJson(path) {
    if (!files.exists(path)) throw new Error('缺少数据文件: ' + path);
    return JSON.parse(files.read(path));
}

function DataStore(dataDir) {
    this.dataDir = dataDir || findDataDir();
    if (this.dataDir.charAt(this.dataDir.length - 1) !== '/') this.dataDir += '/';
    this.uiDir = this.dataDir + 'ui/';
    this._pak = pakMod.getPakForDataDir(this.dataDir);
    this._global = null;
    this._index = null;
    this._playbook = null;
}

DataStore.prototype.globalLocators = function () {
    if (!this._global) {
        if (this._pak && this._pak.has('global_locators.json')) {
            this._global = this._pak.readJson('global_locators.json');
        } else {
            this._global = readJson(this.dataDir + 'global_locators.json');
        }
    }
    return this._global;
};

DataStore.prototype.stageIndex = function () {
    if (!this._index) {
        if (this._pak && this._pak.has('stage_index.json')) {
            this._index = this._pak.readJson('stage_index.json');
        } else {
            var p = this.dataDir + 'stage_index.json';
            if (files.exists(p)) this._index = readJson(p);
            else this._index = {};
        }
    }
    return this._index;
};

DataStore.prototype.loadStage = function (stageNo) {
    var rel = 'stages/' + stageNo + '.json';
    if (this._pak && this._pak.has(rel)) {
        return this._pak.readJson(rel);
    }
    var splitPath = this.dataDir + rel;
    if (files.exists(splitPath)) {
        return readJson(splitPath);
    }
    if (!this._playbook) {
        this._playbook = readJson(this.dataDir + 'playbook.json');
    }
    var list = this._playbook.stages || [];
    for (var i = 0; i < list.length; i++) {
        if (list[i].stage === stageNo) return list[i];
    }
    throw new Error('找不到第 ' + stageNo + ' 关数据');
};

DataStore.prototype.mergeLocators = function (stage) {
    var gl = this.globalLocators();
    var sl = stage.locators || {};
    var out = {};
    for (var k in gl) out[k] = gl[k];
    for (var k2 in sl) out[k2] = sl[k2];
    return out;
};

module.exports = { DataStore: DataStore, findDataDir: findDataDir };
'''


def patch_digits_js(src: str) -> str:
    old = '''var _glyphCache = null;

function loadGlyphs(dataDir) {
    if (_glyphCache) return _glyphCache;
    var p = dataDir + 'digit_glyphs.json';
    if (!files.exists(p)) throw new Error('缺少字形表: ' + p);
    var raw = JSON.parse(files.read(p));'''
    new = '''var pakMod = require('./pak.js');
var _glyphCache = null;

function loadGlyphs(dataDir) {
    if (_glyphCache) return _glyphCache;
    var pk = pakMod.getPakForDataDir(dataDir);
    var raw;
    if (pk && pk.has('digit_glyphs.json')) {
        raw = pk.readJson('digit_glyphs.json');
    } else {
        var p = dataDir + 'digit_glyphs.json';
        if (!files.exists(p)) throw new Error('缺少字形表: ' + p);
        raw = JSON.parse(files.read(p));
    }'''
    norm_src = src.replace('\r\n', '\n')
    assert old in norm_src, 'digits.js patch anchor not found'
    return norm_src.replace(old, new, 1)


def patch_locator_js(src: str) -> str:
    s = src.replace('\r\n', '\n')

    # 1) 引入 pak.js
    a1 = "var initOpenCv = require('./frame.js').initOpenCv;"
    r1 = "var initOpenCv = require('./frame.js').initOpenCv;\nvar pakMod = require('./pak.js');"
    assert a1 in s, 'locator.js anchor 1 not found'
    s = s.replace(a1, r1, 1)

    # 2) decodeTemplateFile + decodeTemplate (支持 pak 直读)
    a2 = '''/** 解码模板：同时保留 OpenCV RGBA Mat（C++ 0.2ms 匹配）与必要时的 int[]（用于遮罩/笔画兜底） */
function decodeTemplateFile(path, needPx) {
    var cv = initOpenCv();
    var bmp = BitmapFactory.decodeFile(path);
    if (!bmp) throw new Error('模板解码失败: ' + path);
    try {
        var w = bmp.getWidth(), h = bmp.getHeight();
        var mat = null;
        if (cv) {
            mat = new cv.Mat();
            cv.Utils.bitmapToMat(bmp, mat); // CV_8UC4 RGBA，与 captureScreen().getMat() 通道完全一致
        }
        var px = null;
        if (!cv || needPx || (w === hand.LABEL_W && h === hand.LABEL_H)) {
            px = util.java.array('int', w * h);
            bmp.getPixels(px, 0, w, 0, 0, w, h);
        }
        return { w: w, h: h, mat: mat, px: px };
    } finally {
        try { bmp.recycle(); } catch (e) {}
    }
}'''
    r2 = '''/** 解码位图模板：同时保留 OpenCV RGBA Mat（C++ 0.2ms 匹配）与必要时的 int[]（用于遮罩/笔画兜底） */
function decodeTemplateBitmap(bmp, needPx, tag) {
    var cv = initOpenCv();
    if (!bmp) throw new Error('模板解码失败: ' + tag);
    try {
        var w = bmp.getWidth(), h = bmp.getHeight();
        var mat = null;
        if (cv) {
            mat = new cv.Mat();
            cv.Utils.bitmapToMat(bmp, mat); // CV_8UC4 RGBA，与 captureScreen().getMat() 通道完全一致
        }
        var px = null;
        if (!cv || needPx || (w === hand.LABEL_W && h === hand.LABEL_H)) {
            px = util.java.array('int', w * h);
            bmp.getPixels(px, 0, w, 0, 0, w, h);
        }
        return { w: w, h: h, mat: mat, px: px };
    } finally {
        try { bmp.recycle(); } catch (e) {}
    }
}

function decodeTemplateFile(path, needPx) {
    return decodeTemplateBitmap(BitmapFactory.decodeFile(path), needPx, path);
}

function decodeTemplate(uiDir, rel, needPx) {
    var pk = pakMod.getPakForUiDir(uiDir);
    if (pk) {
        var bmp = pk.decodeUiBitmap(rel);
        if (bmp) return decodeTemplateBitmap(bmp, needPx, rel);
    }
    return decodeTemplateFile(resolveTemplatePath(uiDir, rel), needPx);
}'''
    assert a2 in s, 'locator.js anchor 2 not found'
    s = s.replace(a2, r2, 1)

    # 3) preloadStageTemplates
    a3 = '''    function loadRel(rel, needPx) {
        if (!rel || cache[rel]) return;
        var p = resolveTemplatePath(ctx.uiDir, rel);
        if (!files.exists(p)) return;
        cache[rel] = decodeTemplateFile(p, needPx);
        loaded++;
    }'''
    r3 = '''    var pk = pakMod.getPakForUiDir(ctx.uiDir);
    function loadRel(rel, needPx) {
        if (!rel || cache[rel]) return;
        if (pk) {
            if (!pk.hasUi(rel)) return;
            cache[rel] = decodeTemplate(ctx.uiDir, rel, needPx);
            loaded++;
            return;
        }
        var p = resolveTemplatePath(ctx.uiDir, rel);
        if (!files.exists(p)) return;
        cache[rel] = decodeTemplateFile(p, needPx);
        loaded++;
    }'''
    assert a3 in s, 'locator.js anchor 3 not found'
    s = s.replace(a3, r3, 1)

    # 4) loadDyingPatterns
    a4 = '''function loadDyingPatterns(uiDir) {
    if (_dyingPatternsCache[uiDir]) return _dyingPatternsCache[uiDir];
    var p = resolveTemplatePath(uiDir, 'ui/dying_response.png');
    if (!files.exists(p)) return null;
    var bmp = BitmapFactory.decodeFile(p);'''
    r4 = '''function loadDyingPatterns(uiDir) {
    if (_dyingPatternsCache[uiDir]) return _dyingPatternsCache[uiDir];
    var pk = pakMod.getPakForUiDir(uiDir);
    var bmp = null;
    if (pk) {
        bmp = pk.decodeUiBitmap('ui/dying_response.png');
    } else {
        var p = resolveTemplatePath(uiDir, 'ui/dying_response.png');
        if (!files.exists(p)) return null;
        bmp = BitmapFactory.decodeFile(p);
    }'''
    assert a4 in s, 'locator.js anchor 4 not found'
    s = s.replace(a4, r4, 1)

    # 5) Screen.prototype.template
    a5 = '''Screen.prototype.template = function (rel, needPx) {
    var cache = this.ctx.templates;
    if (!cache[rel]) {
        cache[rel] = decodeTemplateFile(resolveTemplatePath(this.ctx.uiDir, rel), !!needPx);
    } else if (needPx && !cache[rel].px) {
        cache[rel] = decodeTemplateFile(resolveTemplatePath(this.ctx.uiDir, rel), true);
    }
    return cache[rel];
};'''
    r5 = '''Screen.prototype.template = function (rel, needPx) {
    var cache = this.ctx.templates;
    if (!cache[rel]) {
        cache[rel] = decodeTemplate(this.ctx.uiDir, rel, !!needPx);
    } else if (needPx && !cache[rel].px) {
        cache[rel] = decodeTemplate(this.ctx.uiDir, rel, true);
    }
    return cache[rel];
};'''
    assert a5 in s, 'locator.js anchor 5 not found'
    s = s.replace(a5, r5, 1)

    # 6) getTextTplMap
    a6 = '''function getTextTplMap(uiDir) {
    if (TEXT_TPL_MAP !== null) return TEXT_TPL_MAP;
    TEXT_TPL_MAP = {};
    try {
        var idxPath = resolveTemplatePath(uiDir, 'ui/text_tpl/index.json');
        if (files.exists(idxPath)) {
            TEXT_TPL_MAP = JSON.parse(files.read(idxPath));
        }
    } catch (e) {}
    return TEXT_TPL_MAP;
}'''
    r6 = '''function getTextTplMap(uiDir) {
    if (TEXT_TPL_MAP !== null) return TEXT_TPL_MAP;
    TEXT_TPL_MAP = {};
    try {
        var pk = pakMod.getPakForUiDir(uiDir);
        if (pk && pk.has('ui/text_tpl/index.json')) {
            TEXT_TPL_MAP = pk.readJson('ui/text_tpl/index.json');
        } else {
            var idxPath = resolveTemplatePath(uiDir, 'ui/text_tpl/index.json');
            if (files.exists(idxPath)) {
                TEXT_TPL_MAP = JSON.parse(files.read(idxPath));
            }
        }
    } catch (e) {}
    return TEXT_TPL_MAP;
}'''
    assert a6 in s, 'locator.js anchor 6 not found'
    s = s.replace(a6, r6, 1)

    return s


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=DEFAULT_OUT, help='Output standalone release project directory')
    ap.add_argument('--no-obf', action='store_true', help='Skip JS obfuscation of engine/*.js')
    args = ap.parse_args()

    out_dir = os.path.abspath(args.out)
    out_engine = os.path.join(out_dir, 'engine')
    out_data = os.path.join(out_dir, 'data')

    if os.path.exists(out_dir):
        shutil.rmtree(out_dir)
    os.makedirs(out_engine, exist_ok=True)
    os.makedirs(out_data, exist_ok=True)

    # 1) 生成随机 16 字节 AES-128 密钥并打包 assets.pak
    aes_key = secrets.token_bytes(16)
    build_pak(os.path.join(SRC_ROOT, 'data'), os.path.join(out_data, 'assets.pak'), aes_key)

    # 2) 复制并适配 engine/*.js + 生成 engine/pak.js
    with open(os.path.join(out_engine, 'pak.js'), 'w', encoding='utf-8', newline='\n') as f:
        f.write(generate_pak_js(aes_key))

    src_engine = os.path.join(SRC_ROOT, 'engine')
    for fn in sorted(os.listdir(src_engine)):
        if not fn.endswith('.js'):
            continue
        sp = os.path.join(src_engine, fn)
        dp = os.path.join(out_engine, fn)
        with open(sp, 'r', encoding='utf-8') as rf:
            content = rf.read()
        if fn == 'data.js':
            content = patch_data_js(content)
        elif fn == 'digits.js':
            content = patch_digits_js(content)
        elif fn == 'locator.js':
            content = patch_locator_js(content)
        with open(dp, 'w', encoding='utf-8', newline='\n') as wf:
            wf.write(content)

    # 3) 复制 main.js（保留 E4X UI 壳不混淆）与 project.json（V1.0.0 + 必选 OPENCV 库）
    with open(os.path.join(SRC_ROOT, 'main.js'), 'r', encoding='utf-8') as rf:
        main_js = rf.read()
    with open(os.path.join(out_dir, 'main.js'), 'w', encoding='utf-8', newline='\n') as wf:
        wf.write(main_js)

    with open(os.path.join(SRC_ROOT, 'project.json'), 'r', encoding='utf-8') as rf:
        proj = json.load(rf)
    proj['versionName'] = '1.0.0'
    proj['versionCode'] = 100
    proj['libs'] = ['OPENCV']
    with open(os.path.join(out_dir, 'project.json'), 'w', encoding='utf-8', newline='\n') as wf:
        json.dump(proj, wf, ensure_ascii=False, indent=2)

    # 4) 混淆前先用 node -c 校验语法
    for fn in sorted(os.listdir(out_engine)):
        if fn.endswith('.js'):
            subprocess.run(['node', '-c', os.path.join(out_engine, fn)], check=True)
    print('[check] All un-obfuscated release engine/*.js passed node -c')

    # 5) Rhino 安全混淆 engine/*.js
    obf_script = os.path.join(SRC_ROOT, 'tools', 'obfuscate_engine.js')
    obf_deps = os.path.join(SRC_ROOT, 'tools', 'obf_deps', 'node_modules', 'javascript-obfuscator')
    if not args.no_obf and os.path.isdir(obf_deps):
        subprocess.run(['node', obf_script, out_engine], check=True)
        for fn in sorted(os.listdir(out_engine)):
            if fn.endswith('.js'):
                subprocess.run(['node', '-c', os.path.join(out_engine, fn)], check=True)
        print('[check] All obfuscated release engine/*.js passed node -c')
    elif not args.no_obf:
        print('[warn] javascript-obfuscator not installed, skipping JS obfuscation')

    # 6) 统计发布包文件总数
    total_files = 0
    total_bytes = 0
    for dp, _, fns in os.walk(out_dir):
        for fn in fns:
            total_files += 1
            total_bytes += os.path.getsize(os.path.join(dp, fn))
    print(f'[done] Standalone release project ready: {out_dir}')
    print(f'[done] Total files: {total_files} (down from 21,340+), Total size: {total_bytes/1048576:.2f} MB')


if __name__ == '__main__':
    main()
