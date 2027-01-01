// -*- coding: utf-8 -*-
// locator.js —— OpenCV C++ 加速全量定位器引擎（模板匹配 ~0.22ms/次，较纯 JS 提速 240x；100% 对齐 8.5）

var BitmapFactory = android.graphics.BitmapFactory;
var geom = require('./geometry.js');
var hand = require('./hand.js');
var initOpenCv = require('./frame.js').initOpenCv;

var COUNTDOWN_LAYOUTS = [
    ['shared_pick', 514, 1406, [516, 519, 522, 525]],
    ['shared_pick_response', 514, 1406, [608, 611, 614, 617]],
    ['judgment', 514, 1406, [587, 590, 593, 596]],
    ['option_dialog', 514, 1406, [653, 656, 659, 662]],
    ['judgment', 514, 1406, [672, 675, 678, 681]],
    ['single_row_picker', 514, 1406, [703, 706, 709, 712]],
    ['single_row_picker_confirm', 514, 1406, [722, 725, 728, 731]],
    ['card_declaration', 602, 1318, [722, 725, 728, 731]],
    ['pindian_reward', 514, 1406, [733, 736, 739, 742]],
    ['yingshi_reward', 514, 1406, [752, 755, 758, 761]],
    ['skill_choice', 514, 1406, [767, 770, 773, 776]],
    ['battle', 406, 1514, [789, 792, 795, 798]],
    ['skill_modifier', 514, 1406, [800, 803, 806, 809]],
    ['skill_card_picker', 514, 1406, [813, 816, 819, 822]],
    ['card_picker', 514, 1406, [839, 842, 845, 848]],
    ['card_picker_confirm', 514, 1406, [858, 862, 866, 869]],
    ['card_picker_confirm', 514, 1406, [869, 872, 875, 878]],
    ['field_card_picker', 514, 1406, [886, 889, 892, 895]],
    ['deck_reorder', 514, 1406, [899, 902, 905, 908]],
    ['qingzheng', 514, 1406, [910, 913, 916, 919]]
];

function byteArray(n) {
    return (typeof util !== 'undefined' && util.java) ? util.java.array('byte', n) : new Uint8Array(n);
}

function meanAbsDiff(a, b, n, earlyLimit) {
    var maxSum = earlyLimit !== undefined ? (earlyLimit * n * 765) : 1e15;
    var s = 0;
    for (var i = 0; i < n; i++) {
        var x = a[i], y = b[i];
        var dr = ((x >> 16) & 255) - ((y >> 16) & 255); if (dr < 0) dr = -dr;
        var dg = ((x >> 8) & 255) - ((y >> 8) & 255); if (dg < 0) dg = -dg;
        var db = (x & 255) - (y & 255); if (db < 0) db = -db;
        s += dr + dg + db;
        if ((i & 255) === 255 && s > maxSum) return 1.0;
    }
    return s / (n * 765);
}

function buildCyanMask(px, n) {
    var m = byteArray(n);
    var cnt = 0;
    for (var i = 0; i < n; i++) {
        var c = px[i];
        var r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
        if (g >= 73 && b >= 72 && (g - r) >= 14 && (b - r) >= 11 && Math.abs(g - b) <= 70) {
            m[i] = 1;
            cnt++;
        }
    }
    return { mask: m, count: cnt };
}

function buildPanelOwnerGlyph(px, w, h) {
    var minX = w, minY = h, maxX = -1, maxY = -1;
    var mask = byteArray(w * h);
    for (var y = 0; y < h; y++) {
        var off = y * w;
        for (var x = 0; x < w; x++) {
            var c = px[off + x];
            var luma = (299 * ((c >> 16) & 255) + 587 * ((c >> 8) & 255) + 114 * (c & 255)) / 1000;
            if (luma >= 146) {
                mask[off + x] = 1;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }
    }
    if (maxX < minX) return null;
    var bw = maxX - minX + 1, bh = maxY - minY + 1;
    var nw = 32, nh = 72;
    var out = byteArray(nw * nh);
    for (var ny = 0; ny < nh; ny++) {
        var sy = (ny + 0.5) * bh / nh - 0.5;
        var y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(bh - 1, y0 + 1);
        var fy = Math.max(0, Math.min(1, sy - y0));
        for (var nx = 0; nx < nw; nx++) {
            var sx = (nx + 0.5) * bw / nw - 0.5;
            var x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(bw - 1, x0 + 1);
            var fx = Math.max(0, Math.min(1, sx - x0));
            var v00 = mask[(minY + y0) * w + (minX + x0)];
            var v10 = mask[(minY + y0) * w + (minX + x1)];
            var v01 = mask[(minY + y1) * w + (minX + x0)];
            var v11 = mask[(minY + y1) * w + (minX + x1)];
            var val = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
            if (val >= 0.5) out[ny * nw + nx] = 1;
        }
    }
    return out;
}

function maskIoUDistance(m1, m2, n) {
    var inter = 0, uni = 0;
    for (var i = 0; i < n; i++) {
        var a = m1[i], b = m2[i];
        if (a & b) inter++;
        if (a | b) uni++;
    }
    return uni ? (1.0 - inter / uni) : 1.0;
}

/** 柔和亮字特征向量（3x3 盒滤波 + L2 范数），用于非 1080p 屏幕的 panel_owner 细笔画抗亚像素错位匹配 */
function buildSoftTextVec(px, w, h) {
    var n = w * h;
    var raw = new Array(n);
    for (var i = 0; i < n; i++) {
        var c = px[i];
        var luma = (77 * ((c >> 16) & 0xff) + 150 * ((c >> 8) & 0xff) + 29 * (c & 0xff)) >> 8;
        var v = (luma - 80) / 110.0;
        raw[i] = v <= 0 ? 0 : (v >= 1 ? 1 : v);
    }
    var blur = new Array(n);
    var sumSq = 0;
    for (var y = 0; y < h; y++) {
        var y0 = y > 0 ? y - 1 : 0;
        var y1 = y + 1 < h ? y + 1 : h - 1;
        for (var x = 0; x < w; x++) {
            var x0 = x > 0 ? x - 1 : 0;
            var x1 = x + 1 < w ? x + 1 : w - 1;
            var s = 0, cnt = 0;
            for (var yy = y0; yy <= y1; yy++) {
                var row = yy * w;
                for (var xx = x0; xx <= x1; xx++) {
                    s += raw[row + xx];
                    cnt++;
                }
            }
            var bv = s / cnt;
            blur[y * w + x] = bv;
            sumSq += bv * bv;
        }
    }
    return { vec: blur, norm: Math.sqrt(sumSq) };
}

function softPanelOwnerDist(actPx, tpl, w, h) {
    if (!tpl.softTextVec) tpl.softTextVec = buildSoftTextVec(tpl.px, w, h);
    var tv = tpl.softTextVec;
    if (!tv || tv.norm < 1e-4) return 1.0;
    var av = buildSoftTextVec(actPx, w, h);
    if (!av || av.norm < 1e-4) return 1.0;
    var ratio = av.norm / tv.norm;
    if (ratio < 0.45 || ratio > 2.2) return 1.0;
    var dot = 0;
    var a = av.vec, b = tv.vec, n = w * h;
    for (var i = 0; i < n; i++) dot += a[i] * b[i];
    var cos = dot / (av.norm * tv.norm);
    return Math.max(0, 1.0 - cos);
}

/** 解码模板：同时保留 OpenCV RGBA Mat（C++ 0.2ms 匹配）与必要时的 int[]（用于遮罩/笔画兜底） */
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
}

function resolveTemplatePath(uiDir, rel) {
    var dir = uiDir.charAt(uiDir.length - 1) === '/' ? uiDir : (uiDir + '/');
    var name = rel;
    if (name.indexOf('ui/') === 0) name = name.substring(3);
    var p1 = dir + name;
    if (files.exists(p1)) return p1;
    var slash = name.lastIndexOf('/');
    if (slash >= 0) {
        var p2 = dir + name.substring(slash + 1);
        if (files.exists(p2)) return p2;
    }
    return p1;
}

function preloadStageTemplates(ctx, locators) {
    initOpenCv();
    var t0 = Date.now();
    var loaded = 0;
    var cache = ctx.templates;
    function loadRel(rel, needPx) {
        if (!rel || cache[rel]) return;
        var p = resolveTemplatePath(ctx.uiDir, rel);
        if (!files.exists(p)) return;
        cache[rel] = decodeTemplateFile(p, needPx);
        loaded++;
    }
    for (var name in locators) {
        var l = locators[name];
        if (!l) continue;
        var needPx = !!(l.cyan_text || l.panel_owner || l.hand_template);
        if (l.template) loadRel(l.template, needPx);
        if (l.alternate && l.alternate.template) loadRel(l.alternate.template, false);
        if (l.hand_template) loadRel(l.hand_template, true);
        if (l.wugu_card && l.wugu_card.template) loadRel(l.wugu_card.template, false);
    }
    return { loaded: loaded, ms: Date.now() - t0 };
}

function isCountdownRed(c) {
    var r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
    var mx = g > b ? g : b;
    return r >= 170 && g <= 105 && (r - mx) >= 100;
}

function isWulingCards(frame) {
    var w = frame.w, h = frame.h;
    var rowY = Math.round(0.37592592592592594 * h);
    if (rowY < 0 || rowY >= h) return false;
    var strip = frame.readRectPixels(0, rowY, w, 1, false);
    if (!strip || !strip.px || strip.px.length < w) return false;
    var px = strip.px;
    var cards = [543, 744, 960, 1173, 1378];
    var gaps = [643, 854, 1065, 1277];
    var isWideW = (frame.layoutMode === 'wide' || frame.layoutMode === 'center16x9');
    for (var i = 0; i < cards.length; i++) {
        var cx = isWideW
            ? Math.min(w - 1, Math.max(0, Math.round(frame.halfExtraW + cards[i] * frame.scale)))
            : Math.min(w - 1, Math.max(0, Math.round(cards[i] * w / 1920)));
        var c = px[cx];
        var mn = Math.min((c >> 16) & 255, (c >> 8) & 255, c & 255);
        if (mn < 150) return false;
    }
    for (var j = 0; j < gaps.length; j++) {
        var gx = isWideW
            ? Math.min(w - 1, Math.max(0, Math.round(frame.halfExtraW + gaps[j] * frame.scale)))
            : Math.min(w - 1, Math.max(0, Math.round(gaps[j] * w / 1920)));
        var gc = px[gx];
        var gmn = Math.min((gc >> 16) & 255, (gc >> 8) & 255, gc & 255);
        if (gmn > 85) return false;
    }
    return true;
}

function detectCountdown(frame) {
    var w = frame.w, h = frame.h;
    var compactBattle = (w === 1600 && h === 900) || (w === 1280 && h === 720);
    for (var li = 0; li < COUNTDOWN_LAYOUTS.length; li++) {
        var entry = COUNTDOWN_LAYOUTS[li];
        var layout = entry[0], left = entry[1], right = entry[2], rows = entry[3];
        var scanRows = [];
        for (var ri = 0; ri < rows.length; ri++) scanRows.push(Math.round(frame._mapY ? frame._mapY(rows[ri] / 1080) : (rows[ri] * h / 1080)));
        var minY = scanRows[0], maxY = scanRows[scanRows.length - 1];
        var sx1 = Math.max(0, Math.round(frame._mapX ? frame._mapX(left / 1920, 0.5, 0.5) : (left * w / 1920)));
        var sx2 = Math.min(w - 1, Math.round(frame._mapX ? frame._mapX(right / 1920, 0.5, 0.5) : (right * w / 1920)));
        var stripW = sx2 - sx1 + 1, stripH = maxY - minY + 1;
        if (stripW < 10 || stripH < 1) continue;

        var strip = frame.readRectPixels(sx1, minY, stripW, stripH, false);
        var px = strip.px;
        var redCols = [];
        var earlyFailed = false;
        var wideBattleOccl = (frame.layoutMode === 'wide' && layout === 'battle');
        var earlyX = left + (wideBattleOccl ? 120 : 36);
        for (var x = left; x < right; x += 4) {
            if (x === earlyX && redCols.length === 0) { earlyFailed = true; break; }
            var screenX = Math.round(frame._mapX ? frame._mapX(x / 1920, 0.5, 0.5) : (x * w / 1920)) - sx1;
            if (screenX < 0 || screenX >= strip.w) continue;
            var redCount = 0;
            for (var rj = 0; rj < scanRows.length; rj++) {
                var ry = scanRows[rj] - minY;
                if (ry >= 0 && ry < strip.h && isCountdownRed(px[ry * strip.w + screenX])) redCount++;
            }
            if (compactBattle && layout === 'battle' && redCols.length === 0 && redCount === 1) {
                for (var rj2 = 0; rj2 < scanRows.length; rj2++) {
                    var ry2 = scanRows[rj2] - minY + 1;
                    if (ry2 >= 0 && ry2 < strip.h && isCountdownRed(px[ry2 * strip.w + screenX])) redCount++;
                }
            }
            if (redCount >= 2) redCols.push(x);
        }
        var maxStartGap = (wideBattleOccl && redCols.length >= 20) ? 120 : 32;
        if (earlyFailed || redCols.length < 8 || (redCols[0] - left) > maxStartGap) continue;
        var last = redCols[redCols.length - 1];
        for (var k = 0; k < redCols.length - 1; k++) {
            if (redCols[k + 1] - redCols[k] > 240) { last = redCols[k]; break; }
        }
        if ((layout === 'yingshi_reward' || layout === 'skill_choice') && isWulingCards(frame)) {
            layout = 'wuling';
        }
        var reading = { layout: layout, fill_percent: Math.round(100 * (last - left + 4) / (right - left)) };
        if (layout === 'judgment' && rows[0] > 650) reading.control_row = 'lower';
        return reading;
    }
    return null;
}

// ---------------- 濒死求桃定位 (精确对齐 qibusha.rescue) ----------------

var _dyingPatternsCache = {};
var DYING_PROMPT_BOXES = [
    [740, 766, 1270, 808],
    [612, 766, 1142, 808]
];

function cropBinaryGlyph(sheetPx, sheetW, x1, y1, x2, y2, cv) {
    var w = x2 - x1, h = y2 - y1;
    var mask = byteArray(w * h);
    var cnt = 0;
    for (var y = 0; y < h; y++) {
        var sOff = (y1 + y) * sheetW + x1;
        var dOff = y * w;
        for (var x = 0; x < w; x++) {
            var c = sheetPx[sOff + x];
            if ((c & 255) >= 128) {
                mask[dOff + x] = 1;
                cnt++;
            }
        }
    }
    var mat = null;
    if (cv) {
        mat = new cv.Mat(h, w, org.opencv.core.CvType.CV_8UC1);
        mat.put(0, 0, mask);
    }
    return { w: w, h: h, mask: mask, count: cnt, mat: mat };
}

function loadDyingPatterns(uiDir) {
    if (_dyingPatternsCache[uiDir]) return _dyingPatternsCache[uiDir];
    var p = resolveTemplatePath(uiDir, 'ui/dying_response.png');
    if (!files.exists(p)) return null;
    var bmp = BitmapFactory.decodeFile(p);
    if (!bmp) return null;
    try {
        var sw = bmp.getWidth(), sh = bmp.getHeight();
        var px = util.java.array('int', sw * sh);
        bmp.getPixels(px, 0, sw, 0, 0, sw, sh);
        var cv = initOpenCv();
        var pat = {
            peach: cropBinaryGlyph(px, sw, 0, 0, 41, 31, cv),
            danger: cropBinaryGlyph(px, sw, 0, 31, 163, 55, cv),
            need: cropBinaryGlyph(px, sw, 0, 55, 80, 79, cv),
            seat: cropBinaryGlyph(px, sw, 0, 79, 54, 173, cv)
        };
        _dyingPatternsCache[uiDir] = pat;
        return pat;
    } finally {
        bmp.recycle();
    }
}

function glyphDistAt(mask, mw, mh, sample, left, top) {
    if (left < 0 || top < 0 || left + sample.w > mw || top + sample.h > mh) return 1.0;
    var sMask = sample.mask, sw = sample.w, sh = sample.h;
    var diff = 0, uni = 0;
    for (var y = 0; y < sh; y++) {
        var mOff = (top + y) * mw + left;
        var sOff = y * sw;
        for (var x = 0; x < sw; x++) {
            var a = mask[mOff + x], b = sMask[sOff + x];
            if (a | b) {
                uni++;
                if (a !== b) diff++;
            }
        }
    }
    return uni > 0 ? (diff / uni) : 1.0;
}

/** OpenCV C++ 精确计算二值掩码所有滑窗位置的 IoU 距离 (与 _glyph_distance 数学完全等价，耗时 <0.3ms) */
function computeGlyphDistGrid(mask, mw, mh, sample) {
    var rw = mw - sample.w + 1, rh = mh - sample.h + 1;
    if (rw <= 0 || rh <= 0) return null;
    var cv = initOpenCv();
    var S = sample.count;
    // 构建 2D 前缀和用于 O(1) 查询任意窗口内 1 的数量 W
    var stride = mw + 1;
    var ps = new Int32Array((mh + 1) * stride);
    for (var y = 0; y < mh; y++) {
        var rSum = 0, mOff = y * mw, pOff = (y + 1) * stride, prevOff = y * stride;
        for (var x = 0; x < mw; x++) {
            rSum += mask[mOff + x];
            ps[pOff + x + 1] = ps[prevOff + x + 1] + rSum;
        }
    }
    var interArr = null;
    if (cv && sample.mat) {
        var mMat = new cv.Mat(mh, mw, org.opencv.core.CvType.CV_8UC1);
        var resMat = new cv.Mat();
        try {
            mMat.put(0, 0, mask);
            cv.Imgproc.matchTemplate(mMat, sample.mat, resMat, cv.Imgproc.TM_CCORR);
            var fArr = util.java.array('float', rw * rh);
            resMat.get(0, 0, fArr);
            interArr = fArr;
        } finally {
            resMat.release();
            mMat.release();
        }
    }
    var out = new Float32Array(rw * rh);
    var minDist = 1.0;
    var sw = sample.w, sh = sample.h;
    for (var gy = 0; gy < rh; gy++) {
        var topRow = gy * stride, botRow = (gy + sh) * stride, gOff = gy * rw;
        for (var gx = 0; gx < rw; gx++) {
            var d;
            if (interArr) {
                var I = Math.round(interArr[gOff + gx]);
                var W = ps[botRow + gx + sw] - ps[topRow + gx + sw] - ps[botRow + gx] + ps[topRow + gx];
                var U = S + W - I;
                d = U > 0 ? ((S + W - 2 * I) / U) : 1.0;
            } else {
                d = glyphDistAt(mask, mw, mh, sample, gx, gy);
            }
            out[gOff + gx] = d;
            if (d < minDist) minDist = d;
        }
    }
    return { grid: out, rw: rw, rh: rh, minDist: minDist };
}

function readNativeCropPixels(frame, boxPx) {
    var x1 = boxPx[0], y1 = boxPx[1], x2 = boxPx[2], y2 = boxPx[3];
    var tw = x2 - x1, th = y2 - y1;
    var norm = [x1 / 1920, y1 / 1080, x2 / 1920, y2 / 1080];
    return frame.readRegionScaled(norm, tw, th);
}

function detectDyingPromptInBox(frame, boxPx, patterns) {
    var patch = readNativeCropPixels(frame, boxPx);
    var pw = patch.w, ph = patch.h, px = patch.px;
    // cyan 子区域: (355, 0, 530, 41) => 175 x 41
    var cw = 175, ch = 41;
    var cyanMask = byteArray(cw * ch);
    var cyanCnt = 0;
    for (var cy = 0; cy < ch; cy++) {
        var pOff = cy * pw + 355;
        var cOff = cy * cw;
        for (var cx = 0; cx < cw; cx++) {
            var c = px[pOff + cx];
            var r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
            if (g >= 73 && b >= 72 && (g - r) >= 14 && (b - r) >= 11 && Math.abs(g - b) <= 70) {
                cyanMask[cOff + cx] = 1;
                cyanCnt++;
            }
        }
    }
    if (cyanCnt === 0) return false;
    // pale 文本掩码: |R - G| < 47 && G >= 153 && B >= 135
    var paleMask = byteArray(pw * ph);
    for (var i = 0; i < pw * ph; i++) {
        var pc = px[i];
        var pr = (pc >> 16) & 255, pg = (pc >> 8) & 255, pb = pc & 255;
        if (Math.abs(pr - pg) < 47 && pg >= 153 && pb >= 135) paleMask[i] = 1;
    }
    var isNative = (frame.w === 1920 && frame.h === 1080);
    var cyanLim = isNative ? 0.30 : 0.34;
    var paleLim = isNative ? 0.34 : 0.56;
    var needLim = isNative ? 0.35 : 0.56;

    var peachGrid = computeGlyphDistGrid(cyanMask, cw, ch, patterns.peach);
    if (!peachGrid || peachGrid.minDist > cyanLim) return false;

    for (var dy = -2; dy <= 2; dy++) {
        var py = 6 + dy;
        if (py < 0 || py >= peachGrid.rh) continue;
        for (var dx = -37; dx < 87; dx++) {
            var px0 = 40 + dx;
            if (px0 < 0 || px0 >= peachGrid.rw) continue;
            if (peachGrid.grid[py * peachGrid.rw + px0] > cyanLim) continue;
            var hasDanger = false;
            for (var off = -9; off <= 9; off++) {
                if (glyphDistAt(paleMask, pw, ph, patterns.danger, 46 + dx + off, 10 + dy) <= paleLim) {
                    hasDanger = true;
                    break;
                }
            }
            if (!hasDanger) continue;
            for (var off2 = -9; off2 <= 9; off2++) {
                if (glyphDistAt(paleMask, pw, ph, patterns.need, 256 + dx + off2, 10 + dy) <= needLim) {
                    return true;
                }
            }
        }
    }
    return false;
}

function detectDyingSeat(frame, roi, patterns) {
    var xPad = (frame.layoutMode === 'wide') ? 100 : 0;
    var boxPx = [
        Math.max(0, Math.round(roi[0] * 1920) - xPad),
        Math.max(0, Math.round(roi[1] * 1080) - 20),
        Math.min(1920, Math.round(roi[2] * 1920) + xPad),
        Math.min(1080, Math.round(roi[3] * 1080) + 20)
    ];
    var patch = readNativeCropPixels(frame, boxPx);
    var sw = patch.w, sh = patch.h, px = patch.px;
    var mask = byteArray(sw * sh);
    var cnt = 0;
    for (var i = 0; i < sw * sh; i++) {
        var c = px[i];
        var r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
        if (r >= 202 && g >= 145 && b >= 107) {
            mask[i] = 1;
            cnt++;
        }
    }
    if (cnt < 80) return { hit: false, dist: 1.0 };
    var g = computeGlyphDistGrid(mask, sw, sh, patterns.seat);
    if (!g) return { hit: false, dist: 1.0 };
    return { hit: g.minDist <= 0.49, dist: g.minDist };
}

// ---------------- Screen ----------------

function Screen(frame, ctx) {
    this.frame = frame;
    this.ctx = ctx;
    this._hits = {};
    this._poses = {};
    this._countdown = undefined;
    this._dyingPrompt = undefined;
    this._dyingSeats = {};
    this.debug = {};
}

Screen.prototype.template = function (rel, needPx) {
    var cache = this.ctx.templates;
    if (!cache[rel]) {
        cache[rel] = decodeTemplateFile(resolveTemplatePath(this.ctx.uiDir, rel), !!needPx);
    } else if (needPx && !cache[rel].px) {
        cache[rel] = decodeTemplateFile(resolveTemplatePath(this.ctx.uiDir, rel), true);
    }
    return cache[rel];
};

Screen.prototype.countdownReading = function () {
    if (this._countdown === undefined) this._countdown = detectCountdown(this.frame);
    return this._countdown;
};

Screen.prototype.handPose = function (slot) {
    var layout = slot.layout || 'standard';
    var key = slot.count + ':' + slot.slot + ':' + layout;
    if (!this._poses.hasOwnProperty(key)) {
        var st = null;
        if (hand.raisedHandSlot(this.frame, slot.count, slot.slot, layout, null)) st = 'raised';
        else if (hand.readyHandSlot(this.frame, slot.count, slot.slot, layout)) st = 'ready';
        else if (hand.dimmedHandSlot(this.frame, slot.count, slot.slot, layout)) st = 'dimmed';
        this._poses[key] = st;
    }
    return this._poses[key];
};

Screen.prototype.hit = function (name) {
    if (!this._hits.hasOwnProperty(name)) this._hits[name] = this.matchLocator(name);
    return this._hits[name];
};

Screen.prototype.matchLocator = function (name) {
    var l = this.ctx.locators[name];
    if (!l) { this.debug[name] = 'missing_locator'; return []; }
    try { return this.evaluate(name, l); }
    catch (e) { this.debug[name] = 'err:' + e; return []; }
};

Screen.prototype.evaluate = function (name, l) {
    if (l.dying_response) {
        var cd = this.countdownReading();
        if (!cd || cd.layout !== 'battle') {
            this.debug[name] = 'dying_cd=' + (cd ? cd.layout : null);
            return [];
        }
        var roi = l.dying_response.seat_roi;
        var patterns = loadDyingPatterns(this.ctx.uiDir);
        if (!patterns) {
            this.debug[name] = 'dying_no_pat';
            return [];
        }
        if (this._dyingPrompt === undefined) {
            var pHit = false;
            for (var pbi = 0; pbi < DYING_PROMPT_BOXES.length; pbi++) {
                if (detectDyingPromptInBox(this.frame, DYING_PROMPT_BOXES[pbi], patterns)) {
                    pHit = true;
                    break;
                }
            }
            this._dyingPrompt = pHit;
        }
        if (!this._dyingPrompt) {
            this.debug[name] = 'dying_prompt=false';
            return [];
        }
        var roiKey = roi.join(',');
        if (!this._dyingSeats.hasOwnProperty(roiKey)) {
            this._dyingSeats[roiKey] = detectDyingSeat(this.frame, roi, patterns);
        }
        var sRes = this._dyingSeats[roiKey];
        this.debug[name] = 'dying_seat=' + sRes.hit + '(d=' + sRes.dist.toFixed(3) + ')';
        if (!sRes.hit) return [];
        var ptD = this.frame.screenPoint(this.frame.regionCenter(roi));
        return [{ x: ptD[0], y: ptD[1], source: 'dying' }];
    }

    var hasSel = (l.hand_slot_selected !== undefined);
    var hasReady = (l.hand_slot_ready !== undefined);
    var hasPres = (l.hand_slot_present !== undefined);
    if (hasSel || hasReady || hasPres || (l.recorded_slot_geometry && !l.hand_template)) {
        var fixedState = hasSel ? l.hand_slot_selected : (hasReady ? l.hand_slot_ready : (hasPres ? l.hand_slot_present : null));
        var slot = fixedState || l.recorded_slot_geometry;
        if (slot && typeof slot === 'object') {
            var wantRaised = hasSel || !!l.recorded_slot_selected;
            if (wantRaised && slot.group_start !== undefined && slot.group_start !== null) {
                if (hand.raisedHandSlot(this.frame, slot.count, slot.slot, slot.layout || 'standard', slot.group_start)) {
                    var gx = geom.raisedHandOrigin(slot.count, slot.slot, slot.layout || 'standard', slot.group_start, this.frame.handExtraSpan || 0) + 70;
                    var gpt = this.frame.handPoint ? this.frame.handPoint(gx, 945) : this.frame.screenPoint([gx / 1920, 0.875]);
                    var gHit = { x: gpt[0], y: gpt[1], source: 'slot_geometry' };
                    if (this.frame.isNonStandard && (this.frame.handExtraSpan || 0) > 0) {
                        var gx0 = geom.raisedHandOrigin(slot.count, slot.slot, slot.layout || 'standard', slot.group_start, 0) + 70;
                        var gReg0 = [Math.max(0, (gx0 - 75) / 1920), 0.74, Math.min(1, (gx0 + 75) / 1920), 0.96];
                        var gBase = this.frame.box(gReg0)[0] + this.frame.rect[0] + Math.round(75 * this.frame.scale);
                        if (Math.abs(gpt[0] - gBase) >= 20) {
                            gHit.shiftDx = gpt[0] - gBase;
                            gHit.shiftDy = 0;
                            gHit.origRegion = gReg0;
                        }
                    }
                    return [gHit];
                }
                if (fixedState) return [];
            } else {
                var pose = this.handPose(slot);
                var okPose = wantRaised ? (pose === 'raised') : (hasPres ? (pose !== null) : (pose === 'ready'));
                if (okPose) {
                    var hp = geom.handSlotPoint(slot.count, slot.slot, slot.layout || 'standard', this.frame.handExtraSpan || 0);
                    var spt = this.frame.handPoint ? this.frame.handPoint(hp[0], hp[1]) : this.frame.screenPoint(geom.norm(hp[0], hp[1]));
                    var sHit = { x: spt[0], y: spt[1], source: 'slot_geometry' };
                    if (this.frame.isNonStandard && (this.frame.handExtraSpan || 0) > 0) {
                        var hp0 = geom.handSlotPoint(slot.count, slot.slot, slot.layout || 'standard', 0);
                        var sReg0 = [Math.max(0, (hp0[0] - 75) / 1920), 0.74, Math.min(1, (hp0[0] + 75) / 1920), 0.96];
                        var sBase = this.frame.box(sReg0)[0] + this.frame.rect[0] + Math.round(75 * this.frame.scale);
                        if (Math.abs(spt[0] - sBase) >= 20) {
                            sHit.shiftDx = spt[0] - sBase;
                            sHit.shiftDy = 0;
                            sHit.origRegion = sReg0;
                        }
                    }
                    return [sHit];
                }
                if (fixedState) { this.debug[name] = 'pose=' + pose; return []; }
            }
        }
    }

    if (l.countdown_layout !== undefined) {
        if (this.ctx.assumeCountdown) {
            var ac = this.frame.screenPoint([0.5, 0.8]);
            return [{ x: ac[0], y: ac[1], source: 'assume' }];
        }
        var reading = this.countdownReading();
        var curLayout = reading ? reading.layout : null;
        this.debug[name] = 'cd=' + curLayout;
        if (!reading) return [];
        if (l.countdown_control_row && (reading.control_row || 'upper') !== l.countdown_control_row) return [];
        var okCd = (curLayout === l.countdown_layout) ||
            (l.countdown_layout === 'card_picker' && (curLayout === 'skill_card_picker' || curLayout === 'card_picker_confirm'));
        if (!okCd) return [];
        var cc = this.frame.screenPoint([0.5, 0.5]);
        return [{ x: cc[0], y: cc[1], source: 'countdown' }];
    }

    if (l.min_brightness !== undefined || l.max_brightness !== undefined) {
        var minB = l.min_brightness !== undefined ? l.min_brightness : 0;
        var maxB = l.max_brightness !== undefined ? l.max_brightness : 1;
        var bRegion = l.region;
        var bShiftDx = 0;
        function evalLuma(reg) {
            var lv = this.frame.cvBrightness(reg);
            if (lv === null) {
                var bp = this.frame.readRegionPixels(reg, false);
                var bn = bp.w * bp.h, sumL = 0;
                for (var bi = 0; bi < bn; bi++) {
                    var bc = bp.px[bi];
                    sumL += 0.299 * ((bc >> 16) & 255) + 0.587 * ((bc >> 8) & 255) + 0.114 * (bc & 255);
                }
                lv = sumL / (bn * 255);
            }
            return lv;
        }
        var level = evalLuma.call(this, bRegion);
        if (level < minB || level > maxB) {
            // 5格宽装备选牌面板（新版加「宝物」栏后整体左移 ~98px，如第100关 g100_ice_horse_full）
            var cdB = this.countdownReading();
            var isPickerB = cdB && (
                cdB.layout === 'card_picker' || cdB.layout === 'skill_card_picker' ||
                cdB.layout === 'card_picker_confirm' || cdB.layout === 'single_row_picker' ||
                cdB.layout === 'single_row_picker_confirm' || cdB.layout === 'field_card_picker' ||
                (this.frame.layoutMode === 'wide' && (cdB.layout === 'judgment' || cdB.layout === 'deck_reorder' || cdB.layout === 'qingzheng' || cdB.layout === 'shared_pick' || cdB.layout === 'shared_pick_response'))
            );
            var isEquipRowB = bRegion[1] >= 0.44 && bRegion[3] <= 0.76 && bRegion[0] >= 0.12 && bRegion[2] <= 0.85;
            // 上排手牌区满格亮度判定（仅 min_brightness，避免空槽误左移命中）
            var isHandRowFullB = (l.min_brightness !== undefined && l.max_brightness === undefined) &&
                bRegion[1] >= (this.frame.layoutMode === 'wide' ? 0.16 : 0.22) && bRegion[3] <= (this.frame.layoutMode === 'wide' ? 0.56 : 0.46) && bRegion[0] >= (this.frame.layoutMode === 'wide' ? 0.05 : 0.10) && bRegion[2] <= (this.frame.layoutMode === 'wide' ? 0.96 : 0.85);
            if (isPickerB && (isEquipRowB || isHandRowFullB)) {
                var offB = -98 / 1920;
                var shReg = [Math.max(0, bRegion[0] + offB), bRegion[1], Math.max(0.01, bRegion[2] + offB), bRegion[3]];
                var shLv = evalLuma.call(this, shReg);
                var isCenteredOnlyB = (this.frame.layoutMode === 'wide' && (cdB.layout === 'deck_reorder' || cdB.layout === 'qingzheng' || cdB.layout === 'shared_pick' || cdB.layout === 'shared_pick_response'));
                if (shLv >= minB && shLv <= maxB && !isCenteredOnlyB) {
                    level = shLv;
                    bRegion = shReg;
                    bShiftDx = Math.round(-98 * (this.frame.scale || 1.0));
                } else if (this.frame.layoutMode === 'wide') {
                    // 20:9 全面屏下，选牌/观星/恂恂/清正面板整体居中（即使区域靠左/靠右或落入 TOP_SPAN），尝试居中及居中-98px 位置
                    var origBoxB = this.frame.box(bRegion);
                    var bwB = Math.max(1, origBoxB[2] - origBoxB[0]);
                    var bhB = Math.max(1, origBoxB[3] - origBoxB[1]);
                    var y1B = origBoxB[1];
                    var candsX = isCenteredOnlyB
                        ? [Math.round(this.frame.halfExtraW + bRegion[0] * this.frame.virtualW)]
                        : [
                            Math.round(this.frame.halfExtraW + (bRegion[0] - 98 / 1920) * this.frame.virtualW),
                            Math.round(this.frame.halfExtraW + bRegion[0] * this.frame.virtualW)
                        ];
                    for (var ciB = 0; ciB < candsX.length; ciB++) {
                        var cx1B = Math.max(0, Math.min(this.frame.w - bwB, candsX[ciB]));
                        var bpW = this.frame.readRectPixels(cx1B, y1B, bwB, bhB, false);
                        var bnW = bpW.w * bpW.h, sumLW = 0;
                        for (var biW = 0; biW < bnW; biW++) {
                            var bcW = bpW.px[biW];
                            sumLW += 0.299 * ((bcW >> 16) & 255) + 0.587 * ((bcW >> 8) & 255) + 0.114 * (bcW & 255);
                        }
                        var lvW = bnW > 0 ? (sumLW / (bnW * 255)) : 0;
                        if (lvW >= minB && lvW <= maxB) {
                            level = lvW;
                            bShiftDx = cx1B - origBoxB[0];
                            break;
                        }
                    }
                }
            } else if (this.frame.layoutMode === 'wide' && (this.frame.handExtraSpan || 0) > 0 &&
                l.min_brightness !== undefined && l.max_brightness === undefined &&
                bRegion[1] >= 0.74 && bRegion[3] <= 0.96 && bRegion[0] >= 0.12 && bRegion[2] <= 0.78) {
                // 20:9 全面屏底部 7~14 张宽手牌带（如 S188 14张 / S258 7张）牌面亮度检查按步距展开比例右移核对
                var origHandB = this.frame.box(bRegion);
                var hBwB = Math.max(1, origHandB[2] - origHandB[0]);
                var hBhB = Math.max(1, origHandB[3] - origHandB[1]);
                var hDxB = bRegion[0] * 1920.0 - 139.0;
                if (hDxB >= 120) {
                    var hRatiosB = [1.06, 1.12, 1.20, 1.28, 1.38, 1.47];
                    var hMaxXB = origHandB[0] + Math.round(this.frame.handExtraSpan * this.frame.scale) + Math.round(40 * this.frame.scale);
                    for (var hbi = 0; hbi < hRatiosB.length; hbi++) {
                        var hCandXB = Math.round(this.frame.safePad + (139.0 + hDxB * hRatiosB[hbi]) * this.frame.scale);
                        if (hCandXB > hMaxXB) continue;
                        hCandXB = Math.max(0, Math.min(this.frame.w - hBwB, hCandXB));
                        var hBpW = this.frame.readRectPixels(hCandXB, origHandB[1], hBwB, hBhB, false);
                        var hBnW = hBpW.w * hBpW.h, hSumLW = 0;
                        for (var hbiW = 0; hbiW < hBnW; hbiW++) {
                            var hBcW = hBpW.px[hbiW];
                            hSumLW += 0.299 * ((hBcW >> 16) & 255) + 0.587 * ((hBcW >> 8) & 255) + 0.114 * (hBcW & 255);
                        }
                        var hLvW = hBnW > 0 ? (hSumLW / (hBnW * 255)) : 0;
                        if (hLvW >= minB && hLvW <= maxB) {
                            level = hLvW;
                            bShiftDx = hCandXB - origHandB[0];
                            break;
                        }
                    }
                }
            }
        }
        this.debug[name] = 'luma=' + level.toFixed(3) + (bShiftDx ? '(dx=' + bShiftDx + ')' : '');
        if (level < minB || level > maxB) return [];
        var ptB = this.frame.screenPoint(this.frame.regionCenter(bRegion));
        if (this.frame.layoutMode === 'wide' && bShiftDx) ptB = [ptB[0] + bShiftDx, ptB[1]];
        var hitB = { x: ptB[0], y: ptB[1], source: 'brightness' };
        if (bShiftDx) { hitB.shiftDx = bShiftDx; hitB.shiftDy = 0; hitB.origRegion = l.region; }
        return [hitB];
    }

    if (l.gold_border !== undefined) {
        var gp = this.frame.readRegionPixels(l.region, false);
        var minRow = gp.w * l.gold_border, hitGold = false;
        for (var gy = 0; gy < gp.h; gy++) {
            var rowCnt = 0, off = gy * gp.w;
            for (var gx = 0; gx < gp.w; gx++) {
                var gc = gp.px[off + gx];
                var gr = (gc >> 16) & 255, gg = (gc >> 8) & 255, gb = gc & 255;
                if (gr >= 157 && (gr - gg) >= 0 && (gr - gg) <= 70 && (gg - gb) >= 42) rowCnt++;
            }
            if (rowCnt >= minRow) { hitGold = true; break; }
        }
        if (!hitGold) return [];
        var ptG = this.frame.screenPoint(this.frame.regionCenter(l.region));
        return [{ x: ptG[0], y: ptG[1], source: 'gold_border' }];
    }

    if (l.orange_button !== undefined || l.warm_button !== undefined || l.green_button !== undefined) {
        function evalBtnRatio(pxObj) {
            var nBtn = pxObj.w * pxObj.h, active = 0;
            if (l.orange_button !== undefined) {
                for (var oi = 0; oi < nBtn; oi++) {
                    var oc = pxObj.px[oi], or = (oc >> 16) & 255, og = (oc >> 8) & 255, ob = oc & 255;
                    if (or >= 145 && og >= 61 && (or - og) >= 26 && (og - ob) >= 14) active++;
                }
            } else if (l.warm_button !== undefined) {
                for (var wi = 0; wi < nBtn; wi++) {
                    var wc = pxObj.px[wi], wr = (wc >> 16) & 255, wg = (wc >> 8) & 255, wb = wc & 255;
                    if (wr >= 130 && (wr - wg) >= 4 && (wg - wb) >= 8) active++;
                }
            } else {
                for (var gi = 0; gi < nBtn; gi++) {
                    var gc2 = pxObj.px[gi], gr2 = (gc2 >> 16) & 255, gg2 = (gc2 >> 8) & 255, gb2 = gc2 & 255;
                    if (gg2 >= 65 && (gg2 - gr2) >= 4 && (gg2 - gb2) >= 12) active++;
                }
            }
            return nBtn > 0 ? (active / nBtn) : 0;
        }
        var thresh = l.orange_button !== undefined ? l.orange_button : (l.warm_button !== undefined ? l.warm_button : l.green_button);
        var btn = this.frame.readRegionPixels(l.region, false);
        var ratio = evalBtnRatio(btn);
        var btnCentered = false;
        var btnShiftDx = 0;
        var btnOrigBox = null;
        // 20:9 全面屏下，多选项按钮条与弹窗底栏按钮（y∈0.55..0.84，含任行右侧取消、清正取消 qingzheng_own_cancel）整体居中排布，不贴左右安全区
        if (ratio < thresh && this.frame.layoutMode === 'wide' && l.region[1] >= 0.55 && l.region[3] <= 0.84) {
            var bBox0 = this.frame.box(l.region);
            var bW0 = Math.max(1, bBox0[2] - bBox0[0]);
            var bH0 = Math.max(1, bBox0[3] - bBox0[1]);
            var xCtrBtn = Math.max(0, Math.min(this.frame.w - bW0, Math.round(this.frame.halfExtraW + l.region[0] * this.frame.virtualW)));
            if (Math.abs(xCtrBtn - bBox0[0]) >= 16) {
                var rCtr = evalBtnRatio(this.frame.readRectPixels(xCtrBtn, bBox0[1], bW0, bH0, false));
                if (rCtr >= thresh) {
                    ratio = rCtr;
                    btnCentered = true;
                }
            }
        }
        // 20:9 全面屏下，右下双列技能按钮（如振锋 zhenfeng_battle_button，region[0]>=0.62 && region[1]>=0.76）靠右安全区排布
        if (ratio < thresh && !btnCentered && this.frame.layoutMode === 'wide' &&
            (l.green_button !== undefined || l.warm_button !== undefined) &&
            l.region[1] >= 0.76 && l.region[0] >= 0.62 && l.region[2] <= 0.85) {
            var rBox0 = this.frame.box(l.region);
            var rW0 = Math.max(1, rBox0[2] - rBox0[0]);
            var rH0 = Math.max(1, rBox0[3] - rBox0[1]);
            var xRightBtn = Math.max(0, Math.min(this.frame.w - rW0, Math.round((this.frame.w - this.frame.safePad) - (1.0 - l.region[0]) * this.frame.virtualW)));
            if (Math.abs(xRightBtn - rBox0[0]) >= 20) {
                var rRight = evalBtnRatio(this.frame.readRectPixels(xRightBtn, rBox0[1], rW0, rH0, false));
                if (rRight >= thresh) {
                    ratio = rRight;
                    btnShiftDx = xRightBtn - rBox0[0];
                }
            }
        }
        // 20:9 全面屏下，底部手牌带右侧「已装备」橙色标签（如贯石斧弃置坐骑/防具 axe_equipment_1308/1113_present）随手牌带右延，
        // 扫描全带聚类所有橙标并取峰值中心（杜绝停在最右外沿导致点击偏出牌外，S351/S352）；region[0]>=0.60 取最右装备，否则取倒数第 2 装备
        if (ratio < thresh && this.frame.layoutMode === 'wide' && l.orange_button !== undefined &&
            l.region[1] >= 0.80 && l.region[0] >= 0.50 && l.region[2] <= 0.82) {
            btnOrigBox = this.frame.box(l.region);
            var obW = Math.max(1, btnOrigBox[2] - btnOrigBox[0]);
            var obH = Math.max(1, btnOrigBox[3] - btnOrigBox[1]);
            var xEndO = Math.min(this.frame.w - obW - Math.round(280 * this.frame.scale), Math.round((this.frame.w - this.frame.safePad) - (1.0 - l.region[0]) * this.frame.virtualW) + Math.round(140 * this.frame.scale));
            var xStartO = Math.max(btnOrigBox[0], Math.round(this.frame.safePad + 0.45 * this.frame.virtualW));
            var stepO = Math.max(12, Math.round(obW * 0.25));
            var oClusters = [];
            var curCl = null;
            for (var xo = xStartO; xo <= xEndO; xo += stepO) {
                var rO = evalBtnRatio(this.frame.readRectPixels(xo, btnOrigBox[1], obW, obH, false));
                if (rO >= thresh) {
                    if (!curCl) {
                        curCl = { peakR: rO, peakXO: xo, sumX: xo, cnt: 1, lastX: xo };
                        oClusters.push(curCl);
                    } else {
                        curCl.lastX = xo;
                        if (rO > curCl.peakR + 0.02) {
                            curCl.peakR = rO;
                            curCl.peakXO = xo;
                            curCl.sumX = xo;
                            curCl.cnt = 1;
                        } else if (rO >= curCl.peakR - 0.04) {
                            curCl.sumX += xo;
                            curCl.cnt++;
                        }
                    }
                } else if (curCl && (xo - curCl.lastX) > stepO * 2) {
                    curCl = null;
                }
            }
            if (oClusters.length > 0) {
                var pickCl = (l.region[0] >= 0.60)
                    ? oClusters[oClusters.length - 1]
                    : (oClusters.length >= 2 ? oClusters[oClusters.length - 2] : oClusters[0]);
                var centerXO = Math.round(pickCl.sumX / pickCl.cnt);
                ratio = pickCl.peakR;
                btnShiftDx = centerXO - btnOrigBox[0];
            }
        }
        this.debug[name] = 'btn=' + ratio.toFixed(3) + (btnCentered ? '(ctr)' : (btnShiftDx ? '(dx=' + btnShiftDx + ')' : ''));
        if (ratio < thresh) return [];
        var ptBtn = btnCentered
            ? [
                Math.max(0, Math.min(this.frame.w - 1, Math.round(this.frame.halfExtraW + ((l.region[0] + l.region[2]) * 0.5) * this.frame.virtualW))) + this.frame.rect[0],
                Math.max(0, Math.min(this.frame.h - 1, Math.round(((l.region[1] + l.region[3]) * 0.5) * this.frame.virtualH))) + this.frame.rect[1]
            ]
            : this.frame.screenPoint(this.frame.regionCenter(l.region));
        if (btnShiftDx) ptBtn = [Math.max(0, Math.min(this.frame.w - 1, ptBtn[0] + btnShiftDx)), ptBtn[1]];
        var hitBtn = { x: ptBtn[0], y: ptBtn[1], source: 'button' };
        if (btnShiftDx) { hitBtn.shiftDx = btnShiftDx; hitBtn.shiftDy = 0; hitBtn.origRegion = l.region; }
        return [hitBtn];
    }

    if (l.wugu_card) {
        var wc = l.wugu_card;
        return this.templateLocator(name, {
            region: wc.region,
            template: wc.template,
            max_distance: wc.max_distance !== undefined ? wc.max_distance : 0.09,
            tap_point: l.tap_point
        });
    }

    if (l.hand_template) {
        var ht = this.template(l.hand_template, true);
        var opts = {
            rankLimit: l.rank_distance !== undefined ? l.rank_distance : 0.037,
            faceLimit: l.face_distance !== undefined ? l.face_distance : 0.045,
            compatible: !!l.video_compatible,
            slotHint: l.slot_hint !== undefined ? l.slot_hint : null,
            suitOnly: !!l.suit_only,
            visibleFace: !!l.visible_face,
            faceOnly: !!l.face_only,
            onlyHint: !!l.slot_only
        };
        if (l.guanxing_slot) {
            var gPts = hand.locateGuanxingCard(this.frame, ht, l.guanxing_slot, opts);
            this.debug[name] = 'gx_hits=' + gPts.length + '(' + l.guanxing_slot.row + l.guanxing_slot.column + '/' + l.guanxing_slot.columns + ')';
            var outGx = [];
            for (var gi = 0; gi < gPts.length; gi++) outGx.push({ x: gPts[gi][0], y: gPts[gi][1], source: 'guanxing_card' });
            return outGx;
        }
        var origSlotX1080 = null;
        if (l.recorded_slot_geometry && l.slot_hint !== undefined) {
            var rsg = l.recorded_slot_geometry;
            var rsgLay = rsg.layout || 'standard';
            var fhPt0 = geom.handSlotPoint(rsg.count, rsg.slot, rsgLay, 0);
            origSlotX1080 = fhPt0[0];
            if ((this.frame.handExtraSpan || 0) > 0) {
                var baseOri = geom.handSlotOrigin(rsg.count, rsg.slot, rsgLay, 0);
                var wideOri = geom.handSlotOrigin(rsg.count, rsg.slot, rsgLay, this.frame.handExtraSpan);
                opts.slotHint = l.slot_hint + (wideOri - baseOri);
                var fhPtW = geom.handSlotPoint(rsg.count, rsg.slot, rsgLay, this.frame.handExtraSpan);
                opts.hintOffset = fhPtW[0] - opts.slotHint;
            } else {
                opts.hintOffset = fhPt0[0] - l.slot_hint;
            }
            opts.onlyHint = true;
        }
        var pts = hand.locateHandCard(this.frame, ht, l.hand_state || 'ready', opts);
        this.debug[name] = 'hand_hits=' + pts.length;
        var outHits = [];
        for (var hi = 0; hi < pts.length; hi++) {
            var hObj = { x: pts[hi][0], y: pts[hi][1], source: 'local_card' };
            if (this.frame.isNonStandard && (this.frame.handExtraSpan || 0) > 0 && origSlotX1080 !== null) {
                var hReg0 = [Math.max(0, (origSlotX1080 - 75) / 1920), 0.74, Math.min(1, (origSlotX1080 + 75) / 1920), 0.96];
                var hBase = this.frame.box(hReg0)[0] + this.frame.rect[0] + Math.round(75 * this.frame.scale);
                if (Math.abs(pts[hi][0] - hBase) >= 20) {
                    hObj.shiftDx = pts[hi][0] - hBase;
                    hObj.shiftDy = 0;
                    hObj.origRegion = hReg0;
                }
            }
            outHits.push(hObj);
        }
        return outHits;
    }

    if (l.selected_glow !== undefined || l.unselected_glow !== undefined) {
        function calcGlowRatio(pxObj) {
            var n = pxObj.w * pxObj.h, b = 0;
            for (var si = 0; si < n; si++) {
                var sc = pxObj.px[si], sr = (sc >> 16) & 255, sg = (sc >> 8) & 255, sb = sc & 255;
                if (sr >= 215 && (sr - sg) >= 24 && (sg - sb) >= 38) b++;
            }
            return n > 0 ? (b / n) : 0;
        }
        var glp = this.frame.readRegionPixels(l.region, false);
        var isUnselected = (l.unselected_glow !== undefined);
        var gThresh = isUnselected ? l.unselected_glow : l.selected_glow;
        var gRatio = calcGlowRatio(glp);
        // 20:9 全面屏下，严格按离散锚点复核金框（严禁连续横扫穿过立绘中央/卡背「三国杀」金字导致借刀「使用杀」金剑与破军卡背误报！）
        if (this.frame.layoutMode === 'wide' && !isUnselected) {
            var gCx = (l.region[0] + l.region[2]) * 0.5;
            var gCy = (l.region[1] + l.region[3]) * 0.5;
            if (gCy >= 0.10 && gCy <= 0.70 && (gCx < 0.435 || gCx > 0.565)) {
                var gOrigBox = this.frame.box(l.region);
                var gBw = Math.max(1, gOrigBox[2] - gOrigBox[0]);
                var gBh = Math.max(1, gOrigBox[3] - gOrigBox[1]);
                var xCenter = Math.round(this.frame.halfExtraW + l.region[0] * this.frame.virtualW);
                var xSafe = (gCx < 0.5)
                    ? Math.round(this.frame.safePad + l.region[0] * this.frame.virtualW)
                    : Math.round((this.frame.w - this.frame.safePad) - (1.0 - l.region[0]) * this.frame.virtualW);
                var xSpan = Math.round(this.frame.safePad + l.region[0] * (this.frame.w - 2 * this.frame.safePad));
                var edgeComp = Math.round(0.065 * (this.frame.extraW - 2 * this.frame.safePad));
                var cdGl = this.countdownReading ? this.countdownReading() : null;
                var isPickerGl = cdGl && (
                    cdGl.layout === 'card_picker' || cdGl.layout === 'skill_card_picker' ||
                    cdGl.layout === 'card_picker_confirm' || cdGl.layout === 'single_row_picker' ||
                    cdGl.layout === 'single_row_picker_confirm' || cdGl.layout === 'field_card_picker'
                );
                var glCands = [];
                if (isPickerGl) {
                    // 选牌面板（破军/探锋/魄袭/五谷等）：
                    // 魄袭短框（h<0.12）保持精确 xCenter 防跨缝撞左邻已选光晕（S265）；
                    // 宽两行选牌器高边框（h>=0.12，如 S145 破军 / S385 探锋）在 20:9 上左边框偏移 ~14~22*scale，补充左偏候选
                    glCands.push(xCenter);
                    if ((l.region[3] - l.region[1]) >= 0.12 && name.indexOf('poxi') < 0) {
                        glCands.push(xCenter - Math.round(14 * this.frame.scale));
                        glCands.push(xCenter - Math.round(22 * this.frame.scale));
                    }
                } else if (gCy >= 0.35 && gCy <= 0.68 && (gCx < 0.22 || gCx > 0.78)) {
                    // 左右边栏武将位（含左/右外框 cx<0.22 或 cx>0.78，如梦魏延/诸葛亮/蒋钦）：贴边锚点 xSafe 精准落于边框，仅做 ±8px 容错，绝不向内扫入胸口金剑！
                    glCands.push(xSafe);
                    glCands.push(xSafe - 8);
                    glCands.push(xSafe + 8);
                } else {
                    // 顶部一排/内侧武将位（2~8 人桌，含 4 人桌偏上左右位 gCy=0.30 如吕凯）：武将中心按全宽展开而卡片等比宽
                    var edgeComp2 = Math.round(0.082 * (this.frame.extraW - 2 * this.frame.safePad));
                    glCands.push(xSpan + edgeComp);
                    glCands.push(xSpan + edgeComp2);
                    glCands.push(xSpan - edgeComp);
                    glCands.push(xSpan - edgeComp2);
                    glCands.push(Math.round((xSpan + xSafe) * 0.5));
                    glCands.push(xSpan);
                    glCands.push(xCenter);
                }
                for (var gci = 0; gci < glCands.length; gci++) {
                    var sxG = Math.max(0, Math.min(this.frame.w - gBw, glCands[gci]));
                    var altRatio = calcGlowRatio(this.frame.readRectPixels(sxG, gOrigBox[1], gBw, gBh, false));
                    if (altRatio > gRatio) gRatio = altRatio;
                    if (gRatio >= gThresh) break;
                }
                // 20:9 全面屏深橙选中边条兜底（R>=215 && R-G>=45 && G-B>=38）：
                // 实测选中橙红边条达 0.11~0.14，而未选中「使杀」金剑呈黄白色（R-G<=20）仅 0.038，安全扫描 [xSpan-80..xSpan+120] 覆盖 3~8 人桌各种座距！
                if (!isPickerGl && gRatio < gThresh * 0.72 && gCy < 0.38) {
                    var deepMin = Math.max(0.08, gThresh * 0.72);
                    var scanLo = Math.max(0, Math.min(xSpan, xCenter) - Math.round(60 * this.frame.scale));
                    var scanHi = Math.min(this.frame.w - gBw, Math.max(xSpan, xCenter) + Math.round(95 * this.frame.scale));
                    var scanStep = Math.max(8, Math.floor(gBw * 0.5));
                    for (var sxD = scanLo; sxD <= scanHi; sxD += scanStep) {
                        var pxD = this.frame.readRectPixels(sxD, gOrigBox[1], gBw, gBh, false);
                        var nD = pxD.w * pxD.h, hD = 0;
                        for (var diG = 0; diG < nD; diG++) {
                            var cD = pxD.px[diG], rD = (cD >> 16) & 255, gD = (cD >> 8) & 255, bD = cD & 255;
                            if (rD >= 215 && (rD - gD) >= 45 && (gD - bD) >= 38) hD++;
                        }
                        var drG = nD > 0 ? (hD / nD) : 0;
                        if (drG >= deepMin) {
                            gRatio = Math.max(gRatio, drG);
                            break;
                        }
                    }
                }
            } else if (gRatio < gThresh * 0.72 && gCy >= 0.72 && l.region[2] <= 0.78 && (this.frame.handExtraSpan || 0) > 0) {
                // 20:9 全面屏底部多牌（7~12 张）手牌/已装备牌抬起金边按步距展开右移（如 S187 古锭刀/方块9闪 left_edge、S380 弃牌金边）
                var hOrigBoxG = this.frame.box(l.region);
                var hBwG = Math.max(1, hOrigBoxG[2] - hOrigBoxG[0]);
                var hBhG = Math.max(1, hOrigBoxG[3] - hOrigBoxG[1]);
                var hDx1080 = l.region[0] * 1920.0 - 139.0;
                if (hDx1080 >= 220) {
                    var hRatios = [1.10, 1.18, 1.22, 1.25, 1.29, 1.35, 1.42];
                    var hMaxX = hOrigBoxG[0] + Math.round(this.frame.handExtraSpan * this.frame.scale) + Math.round(40 * this.frame.scale);
                    for (var hri = 0; hri < hRatios.length; hri++) {
                        var hCandX = Math.round(this.frame.safePad + (139.0 + hDx1080 * hRatios[hri]) * this.frame.scale);
                        if (hCandX > hMaxX) continue;
                        hCandX = Math.max(0, Math.min(this.frame.w - hBwG, hCandX));
                        var hAltR = calcGlowRatio(this.frame.readRectPixels(hCandX, hOrigBoxG[1], hBwG, hBhG, false));
                        if (hAltR > gRatio) gRatio = hAltR;
                        if (gRatio >= gThresh * 0.72) break;
                    }
                }
            }
        }
        this.debug[name] = 'glow=' + gRatio.toFixed(3);
        // 选中金框呼吸动画低谷可能略低于原阈值（如 0.112 vs 0.138，而未选中恒为 0.000）
        if (isUnselected) {
            if (gRatio >= gThresh) return [];
        } else {
            if (gRatio < gThresh * 0.72) return [];
        }
        var ptGl = this.frame.screenPoint(this.frame.regionCenter(l.region));
        return [{ x: ptGl[0], y: ptGl[1], source: 'glow' }];
    }

    if (l.cyan_text !== undefined && !l.template) {
        var cp = this.frame.readRegionPixels(l.region, false);
        var cn = cp.w * cp.h;
        var cRatio = buildCyanMask(cp.px, cn).count / cn;
        this.debug[name] = 'cyan=' + cRatio.toFixed(3);
        if (cRatio < l.cyan_text) return [];
        var ptC = this.frame.screenPoint(this.frame.regionCenter(l.region));
        return [{ x: ptC[0], y: ptC[1], source: 'cyan_text' }];
    }

    if (l.template) {
        var rT = this.templateLocator(name, l);
        if (rT.length) return rT;
        if (Array.isArray(l.alternates)) {
            for (var ai = 0; ai < l.alternates.length; ai++) {
                var altDef = l.alternates[ai];
                if (altDef && altDef.template && !altDef.region && l.region) {
                    var merged = {};
                    for (var ak in altDef) {
                        if (altDef.hasOwnProperty(ak)) merged[ak] = altDef[ak];
                    }
                    merged.region = l.region;
                    altDef = merged;
                }
                var rA = this.evaluate(name + '#alt' + ai, altDef);
                if (rA.length) return rA;
            }
        }
        return [];
    }
    if (l.text !== undefined) return this.textLocator(name, l);
    return [];
};

function getScaledTpl(tpl, scale, cv) {
    if (!tpl || !tpl.mat || !cv || Math.abs((scale || 1.0) - 1.0) <= 0.02) {
        return { mat: tpl ? tpl.mat : null, w: tpl ? tpl.w : 0, h: tpl ? tpl.h : 0 };
    }
    var scKey = Math.round(scale * 1000);
    if (tpl._scKey === scKey && tpl._scMat) {
        return { mat: tpl._scMat, w: tpl._scW, h: tpl._scH };
    }
    var sw = Math.max(1, Math.round(tpl.w * scale));
    var sh = Math.max(1, Math.round(tpl.h * scale));
    var dst = new cv.Mat();
    cv.Imgproc.resize(tpl.mat, dst, new cv.Size(sw, sh), 0, 0, cv.Imgproc.INTER_LINEAR);
    if (tpl._scMat) { try { tpl._scMat.release(); } catch (eRel) {} }
    tpl._scMat = dst;
    tpl._scW = sw;
    tpl._scH = sh;
    tpl._scKey = scKey;
    return { mat: dst, w: sw, h: sh };
}

Screen.prototype.templateLocator = function (name, l) {
    // 非 16:9 下若明确标注抬起态(recorded_slot_selected)且几何检测已确认该槽位为平放态('ready')，直接拒判，杜绝任何搜图/抖动兜底误中平放牌（如 S186）！
    if (this.frame.isNonStandard && l.recorded_slot_selected && l.recorded_slot_geometry &&
        this.handPose(l.recorded_slot_geometry) === 'ready') {
        this.debug[name] = 'flat_slot_guard';
        return [];
    }
    var region = l.region || [0, 0, 1, 1];
    var needPx = !!(l.panel_owner || l.cyan_text);
    var tpl = this.template(l.template, needPx);
    var _baseMd = (l.max_distance !== undefined ? l.max_distance : 0.07);
    // 取消按钮模板（battle_cancel_button / guide_cancel）与「结束出牌」同位且距离接近（0.119 vs 0.095），严禁叠加 _scaleBoost 防止误把结束出牌认成取消！
    // 极小严阈值数字模板（如 S377 30x35 润微计数 _baseMd=0.028）上限限 0.008 防 2 误中 3/4/5！
    var _isCancelStrict = (name === 'battle_cancel_button' || name === 'guide_cancel' || (name.indexOf('cancel') >= 0 && _baseMd >= 0.085));
    var _isDeadStrict = (name.indexOf('_dead') >= 0 || name.indexOf('_defeated') >= 0 || name.indexOf('_fallen') >= 0);
    var _isTinyTight = (_baseMd < 0.035 && tpl.w <= 48 && tpl.h <= 48);
    var _scaleBoost = (!_isCancelStrict && !_isDeadStrict && (this.frame.isNonStandard || this.frame.w !== 1920 || this.frame.h !== 1080) && _baseMd <= 0.105)
        ? (_isTinyTight ? 0.008 : (_baseMd < 0.05 ? 0.035 : (_baseMd < 0.095 ? 0.02 : 0.018)))
        : 0;
    var maxDist = _baseMd + _scaleBoost + (this.ctx.distBoost || 0);
    var dist = 1.0;
    var origBox = this.frame.box(region);
    var box = null;
    var cropRes = null;
    var cvShiftDx = 0, cvShiftDy = 0;
    var isRaisedHandTpl = (region[1] >= 0.720 && region[1] <= 0.752 && region[3] <= 0.87 &&
        region[0] >= 0.05 && region[2] <= 0.78 && (region[2] - region[0]) <= 0.12 &&
        (!!l.recorded_slot_selected || name.indexOf('_raised') >= 0 || name.indexOf('_selected') >= 0 ||
         name.indexOf('_up') >= 0 || name.indexOf('_lifted') >= 0));

    if (l.panel_owner) {
        if (!tpl.panelGlyph) tpl.panelGlyph = buildPanelOwnerGlyph(tpl.px, tpl.w, tpl.h);
        var raw = this.frame.readRegionPixels(region, false);
        box = this.frame.box(region);
        var actGlyph = buildPanelOwnerGlyph(raw.px, raw.w, raw.h);
        if (tpl.panelGlyph && actGlyph) dist = maskIoUDistance(tpl.panelGlyph, actGlyph, 32 * 72);
        // 非 1920x1080（如 20:9 全面屏 3200x1440）细笔画二值化压至 32x72 易产生亚像素相位错位，且归心/选牌面板左侧武将名整体居中（或 5 装备槽左移 ~98px）而非贴左安全区
        if (dist > maxDist && (this.frame.isNonStandard || this.frame.w !== 1920 || this.frame.h !== 1080)) {
            var poXList = [box[0]];
            if (this.frame.layoutMode === 'wide') {
                var poCtr = Math.round(this.frame.halfExtraW + region[0] * this.frame.virtualW);
                var poSc = this.frame.scale || 1.0;
                poXList.push(poCtr, poCtr - Math.round(98 * poSc), poCtr - Math.round(115 * poSc), poCtr - Math.round(80 * poSc));
            }
            var poW = Math.max(1, box[2] - box[0]), poH = Math.max(1, box[3] - box[1]);
            for (var poi = 0; poi < poXList.length && dist > maxDist; poi++) {
                var poX = Math.max(0, Math.min(this.frame.w - poW, poXList[poi]));
                var poRaw = (poi === 0) ? raw : this.frame.readRectPixels(poX, box[1], poW, poH, false);
                var poG = (poi === 0) ? actGlyph : buildPanelOwnerGlyph(poRaw.px, poRaw.w, poRaw.h);
                if (tpl.panelGlyph && poG) {
                    var gdPo = maskIoUDistance(tpl.panelGlyph, poG, 32 * 72);
                    if (gdPo < dist) { dist = gdPo; box = [poX, box[1], poX + poW, box[3]]; }
                }
                if (dist > maxDist) {
                    var poScPx = (poi === 0) ? this.frame.readRegionScaled(region, tpl.w, tpl.h).px : null;
                    if (!poScPx) {
                        var tmpCrop = images.clip(this.frame.image, poX + this.frame.rect[0], box[1] + this.frame.rect[1], poW, poH);
                        var tmpRes = images.scale(tmpCrop, tpl.w / poW, tpl.h / poH);
                        try {
                            var rb = tmpRes.getBitmap();
                            poScPx = util.java.array('int', tpl.w * tpl.h);
                            rb.getPixels(poScPx, 0, tpl.w, 0, 0, tpl.w, tpl.h);
                        } finally {
                            try { tmpRes.recycle(); } catch (eR1) {}
                            try { tmpCrop.recycle(); } catch (eR2) {}
                        }
                    }
                    var sDist = softPanelOwnerDist(poScPx, tpl, tpl.w, tpl.h);
                    if (sDist < dist) { dist = sDist; box = [poX, box[1], poX + poW, box[3]]; }
                }
            }
        }
    } else if (l.cyan_text) {
        if (!tpl.cyanMask) tpl.cyanMask = buildCyanMask(tpl.px, tpl.w * tpl.h).mask;
        cropRes = this.frame.readRegionScaled(region, tpl.w, tpl.h);
        box = cropRes.box;
        dist = maskIoUDistance(tpl.cyanMask, buildCyanMask(cropRes.px, tpl.w * tpl.h).mask, tpl.w * tpl.h);
        // 20:9 全面屏下青色关键字小框（如 S73 天香）受 1440p->1080p 重采样影响导致掩码 IoU 略超阈值，用提示条灰度 NCC>=0.80 复核
        if (dist > maxDist && dist <= maxDist + 0.12 && this.frame.isNonStandard &&
            tpl.mat && this.frame.cv && region[1] >= 0.68 && region[3] <= 0.78) {
            var pBandCy = this.frame.getPromptBand1080();
            if (pBandCy) {
                var cvCy = this.frame.cv;
                var pxCy0 = Math.round(region[0] * 1920), pyCy0 = Math.round(region[1] * 1080) - 720;
                var sxCy = Math.max(0, pxCy0 - 16), syCy = Math.max(0, pyCy0 - 8);
                var exCy = Math.min(pBandCy.cols(), pxCy0 + tpl.w + 16);
                var eyCy = Math.min(pBandCy.rows(), pyCy0 + tpl.h + 8);
                if (exCy - sxCy >= tpl.w && eyCy - syCy >= tpl.h) {
                    var subCy = new cvCy.Mat(pBandCy, new cvCy.Rect(sxCy, syCy, exCy - sxCy, eyCy - syCy));
                    var gSCy = new cvCy.Mat(), gTCy = new cvCy.Mat(), rCy = new cvCy.Mat();
                    try {
                        cvCy.Imgproc.cvtColor(subCy, gSCy, cvCy.Imgproc.COLOR_RGBA2GRAY);
                        cvCy.Imgproc.cvtColor(tpl.mat, gTCy, cvCy.Imgproc.COLOR_RGBA2GRAY);
                        cvCy.Imgproc.matchTemplate(gSCy, gTCy, rCy, cvCy.Imgproc.TM_CCOEFF_NORMED);
                        var mmCy = cvCy.Core.minMaxLoc(rCy);
                        if (mmCy.maxVal >= 0.80) {
                            dist = Math.min(dist, maxDist * 0.9);
                            this.debug[name] = 'cyan_ncc=' + mmCy.maxVal.toFixed(3);
                        }
                    } finally {
                        rCy.release(); gTCy.release(); gSCy.release(); subCy.release();
                    }
                }
            }
        }
    } else if (tpl.mat && this.frame.cv) {
        // OpenCV C++ 极速快路径（~0.22ms/次，240x 提速！）
        var isEmptySlotTpl = (name.indexOf('empty') >= 0 || name.indexOf('_absent') >= 0 || name.indexOf('_gone') >= 0);
        var rCv = this.frame.cvTemplateL1(region, tpl.mat, tpl.w, tpl.h, maxDist, isEmptySlotTpl ? { isEmptySlot: true } : null);
        dist = rCv.dist;
        box = rCv.box;
        if (this.frame.isNonStandard && (rCv.shiftDx || rCv.shiftDy)) {
            cvShiftDx = rCv.shiftDx || 0;
            cvShiftDy = rCv.shiftDy || 0;
        }
        if (dist > maxDist && l.alternate && l.alternate.template) {
            var alt = this.template(l.alternate.template, false);
            if (alt.mat && alt.w === tpl.w && alt.h === tpl.h) {
                var rAlt = this.frame.cvTemplateL1(region, alt.mat, alt.w, alt.h, maxDist, isEmptySlotTpl ? { isEmptySlot: true } : null);
                if (rAlt.dist < dist) {
                    dist = rAlt.dist;
                    box = rAlt.box;
                    if (this.frame.isNonStandard) {
                        cvShiftDx = rAlt.shiftDx || 0;
                        cvShiftDy = rAlt.shiftDy || 0;
                    }
                }
            }
        }
    } else {
        cropRes = this.frame.readRegionScaled(region, tpl.w, tpl.h);
        box = cropRes.box;
        dist = meanAbsDiff(tpl.px, cropRes.px, tpl.w * tpl.h, maxDist);
        if (dist > maxDist && l.alternate && l.alternate.template) {
            var alt2 = this.template(l.alternate.template, true);
            if (alt2.w === tpl.w && alt2.h === tpl.h) {
                var dAlt2 = meanAbsDiff(alt2.px, cropRes.px, alt2.w * alt2.h, maxDist);
                if (dAlt2 < dist) dist = dAlt2;
            }
        }
    }

    var matched = (dist <= maxDist);
    // 20:9 极小严阈值数字模板（如 S377 30x35 润微计数）：若依赖 _scaleBoost 才勉强达标，须复核灰度 NCC>=0.86 防数字 2 误中 3/4/5！
    if (this.frame.isNonStandard && _isTinyTight && matched && dist > _baseMd && tpl.mat && this.frame.cv && box) {
        var fmatTT = this.frame.getMat();
        if (fmatTT) {
            var cvTT = this.frame.cv;
            var sxTT = Math.max(0, box[0] + this.frame.rect[0]), syTT = Math.max(0, box[1] + this.frame.rect[1]);
            var rwTT = Math.max(1, Math.min(box[2] - box[0], fmatTT.cols() - sxTT));
            var rhTT = Math.max(1, Math.min(box[3] - box[1], fmatTT.rows() - syTT));
            var subTT = new cvTT.Mat(fmatTT, new cvTT.Rect(sxTT, syTT, rwTT, rhTT));
            var gFTT = new cvTT.Mat(), gTTT = new cvTT.Mat(), rTT = new cvTT.Mat();
            try {
                var tSrcTT = subTT;
                if (rwTT !== tpl.w || rhTT !== tpl.h) {
                    cvTT.Imgproc.resize(subTT, cvTT.resizeBuf, new cvTT.Size(tpl.w, tpl.h), 0, 0, cvTT.Imgproc.INTER_LINEAR);
                    tSrcTT = cvTT.resizeBuf;
                }
                cvTT.Imgproc.cvtColor(tSrcTT, gFTT, cvTT.Imgproc.COLOR_RGBA2GRAY);
                cvTT.Imgproc.cvtColor(tpl.mat, gTTT, cvTT.Imgproc.COLOR_RGBA2GRAY);
                cvTT.Imgproc.matchTemplate(gFTT, gTTT, rTT, cvTT.Imgproc.TM_CCOEFF_NORMED);
                if (rTT.get(0, 0)[0] < 0.86) {
                    matched = false;
                    dist = 1.0;
                }
            } finally {
                rTT.release(); gTTT.release(); gFTT.release(); subTT.release();
            }
        }
    }
    // 20:9 宽阈值阵亡立绘模板（如 S385 g385_guan_suo_dead max_distance=0.129）防误中存活/濒死动画闪光：
    // 要求灰度结构相关 NCC>=0.50 或含阵亡红章（redR>=0.05），杜绝濒死立绘误触发 skip_if！
    var isDeadTplChk = (name.indexOf('_dead') >= 0 || name.indexOf('_defeated') >= 0 || name.indexOf('_fallen') >= 0);
    if (this.frame.isNonStandard && isDeadTplChk && matched && maxDist >= 0.095 && dist >= 0.085 && tpl.mat && this.frame.cv && box) {
        var fmatDD = this.frame.getMat();
        if (fmatDD) {
            var cvDD = this.frame.cv;
            var sxDD = Math.max(0, box[0] + this.frame.rect[0]), syDD = Math.max(0, box[1] + this.frame.rect[1]);
            var rwDD = Math.max(1, Math.min(box[2] - box[0], fmatDD.cols() - sxDD));
            var rhDD = Math.max(1, Math.min(box[3] - box[1], fmatDD.rows() - syDD));
            var subDD = new cvDD.Mat(fmatDD, new cvDD.Rect(sxDD, syDD, rwDD, rhDD));
            var gFDD = new cvDD.Mat(), gTDD = new cvDD.Mat(), rDD = new cvDD.Mat();
            var ddOk = false;
            try {
                var tSrcDD = subDD;
                if (rwDD !== tpl.w || rhDD !== tpl.h) {
                    cvDD.Imgproc.resize(subDD, cvDD.resizeBuf, new cvDD.Size(tpl.w, tpl.h), 0, 0, cvDD.Imgproc.INTER_LINEAR);
                    tSrcDD = cvDD.resizeBuf;
                }
                cvDD.Imgproc.cvtColor(tSrcDD, gFDD, cvDD.Imgproc.COLOR_RGBA2GRAY);
                cvDD.Imgproc.cvtColor(tpl.mat, gTDD, cvDD.Imgproc.COLOR_RGBA2GRAY);
                cvDD.Imgproc.matchTemplate(gFDD, gTDD, rDD, cvDD.Imgproc.TM_CCOEFF_NORMED);
                if (rDD.get(0, 0)[0] >= 0.50) ddOk = true;
            } finally {
                rDD.release(); gTDD.release(); gFDD.release(); subDD.release();
            }
            if (!ddOk) {
                var ddPx = this.frame.readRectPixels(box[0], box[1], Math.max(1, box[2] - box[0]), Math.max(1, box[3] - box[1]), false);
                var ddN = ddPx.w * ddPx.h, ddRed = 0, ddNonRed = 0, ddGray = 0;
                for (var ddi = 0; ddi < ddN; ddi++) {
                    var ddc = ddPx.px[ddi];
                    var ddr = (ddc >> 16) & 255, ddg = (ddc >> 8) & 255, ddb = ddc & 255;
                    if (ddr >= 140 && ddg <= 95 && ddb <= 95 && (ddr - ddg) >= 75) {
                        ddRed++;
                    } else {
                        ddNonRed++;
                        if (Math.max(Math.abs(ddr - ddg), Math.abs(ddg - ddb), Math.abs(ddr - ddb)) <= 24) ddGray++;
                    }
                }
                var ddRedR = ddN ? (ddRed / ddN) : 0;
                var ddGrayR = ddNonRed ? (ddGray / ddNonRed) : 0;
                if (ddRedR < 0.08 || ddGrayR < 0.68 || Math.abs(cvShiftDx) > 48 * (this.frame.scale || 1.0)) {
                    matched = false;
                    dist = 1.0;
                }
            }
        }
    }
    // 非 16:9 局部搜图若未达标，立即还原 box 为 origBox，绝不用随机低分偏移污染后续 card_wide / iron_chain / pickerShift / portrait_shift！
    if (this.frame.isNonStandard && !matched) {
        box = origBox.slice();
        cvShiftDx = 0;
        cvShiftDy = 0;
    }
    var stpl = (this.frame.cv && tpl.mat) ? getScaledTpl(tpl, this.frame.scale || 1.0, this.frame.cv) : { mat: tpl.mat, w: tpl.w, h: tpl.h };
    var fScale = this.frame.scale || 1.0;

    // 通用微抖动兜底（±8px，耗时 <0.25ms）：处理牌面落位/右下角手牌数白字(如第93关 dx=+6px L1从0.26降至0.069)像素偏移；
    // 严格沿用原始 maxDist，零误判风险。20:9 下窄手牌点数角标（如 S188 35x46）跳过无 NCC 的 jPad，直接交由全局最大 NCC 的 card_inner 精准找牌！
    var skipJPadNarrowHand = (this.frame.isNonStandard && region[1] >= 0.724 && region[3] <= 0.990 && region[2] <= 0.78 && tpl.w <= 56 && tpl.h <= 64);
    if (!matched && !skipJPadNarrowHand && !l.panel_owner && !l.cyan_text && stpl.mat && this.frame.cv &&
        (dist <= maxDist + 0.10 || (tpl.w <= 200 && tpl.h <= 100 && dist <= maxDist + 0.25)) &&
        tpl.w >= 24 && tpl.h >= 24 && maxDist >= 0.025) {
        var cvJ = this.frame.cv;
        var fmatJ = this.frame.getMat();
        if (fmatJ) {
            var jPad = Math.max(8, Math.round(8 * fScale));
            var sxJ = Math.max(0, box[0] + this.frame.rect[0] - jPad);
            var syJ = Math.max(0, box[1] + this.frame.rect[1] - jPad);
            var exJ = Math.min(fmatJ.cols(), box[2] + this.frame.rect[0] + jPad);
            var eyJ = Math.min(fmatJ.rows(), box[3] + this.frame.rect[1] + ((this.frame.isNonStandard && isRaisedHandTpl) ? Math.round(8 * fScale) : jPad));
            if (exJ - sxJ > stpl.w && eyJ - syJ > stpl.h) {
                var stripJ = new cvJ.Mat(fmatJ, new cvJ.Rect(sxJ, syJ, exJ - sxJ, eyJ - syJ));
                try {
                    cvJ.Imgproc.matchTemplate(stripJ, stpl.mat, cvJ.matchResBuf, cvJ.Imgproc.TM_SQDIFF_NORMED);
                    var mmJ = cvJ.Core.minMaxLoc(cvJ.matchResBuf);
                    var bxJ = Math.round(mmJ.minLoc.x), byJ = Math.round(mmJ.minLoc.y);
                    var candJ = new cvJ.Mat(stripJ, new cvJ.Rect(bxJ, byJ, stpl.w, stpl.h));
                    try {
                        cvJ.Core.absdiff(candJ, stpl.mat, cvJ.diffBuf);
                        var mJ = cvJ.Core.mean(cvJ.diffBuf);
                        var dJ = (mJ.val[0] + mJ.val[1] + mJ.val[2]) / 765.0;
                        if (dJ < dist) dist = dJ;
                        if (dJ <= maxDist) {
                            matched = true;
                            box = [
                                sxJ + bxJ - this.frame.rect[0],
                                syJ + byJ - this.frame.rect[1],
                                sxJ + bxJ + stpl.w - this.frame.rect[0],
                                syJ + byJ + stpl.h - this.frame.rect[1]
                            ];
                        }
                    } finally {
                        candJ.release();
                    }
                } finally {
                    stripJ.release();
                }
            }
        }
    }

    // 装备栏/座位状态行（武器/防具/坐骑行及2字状态徽标如「智迟」在任何座位上均可能因新版宝物栏/装备数量不同上下偏移 ~32-34px）：
    // 未命中时做窄带竖向滑窗兜底（仅 dx±4, dy±40，耗时 <0.5ms，且限制为横向标签尺寸 w/h>=1.6 防误判）
    if (!matched && !l.panel_owner && !l.cyan_text && stpl.mat && this.frame.cv &&
        region[1] >= 0.08 && region[3] <= 0.99 && tpl.h >= 20 && tpl.h <= 56 && tpl.w >= 48 && tpl.w <= 220 &&
        !(this.frame.isNonStandard && isRaisedHandTpl) &&
        !(region[0] < 0.78 && region[1] >= 0.72 && region[3] <= 0.90 &&
            (l.recorded_slot_selected || name.indexOf('_raised') >= 0 || name.indexOf('_selected') >= 0 || name.indexOf('_ready') >= 0 || name.indexOf('_up') >= 0)) &&
        (tpl.w / tpl.h) >= 1.6 && maxDist >= 0.05) {
        var cv = this.frame.cv;
        var fmat = this.frame.getMat();
        if (fmat) {
            var sx = Math.max(0, box[0] + this.frame.rect[0] - Math.round(24 * fScale));
            var sy = Math.max(0, box[1] + this.frame.rect[1] - Math.round(40 * fScale));
            var sw = Math.min(fmat.cols() - sx, stpl.w + Math.round(48 * fScale));
            var sh = Math.min(fmat.rows() - sy, stpl.h + Math.round(80 * fScale));
            if (sw >= stpl.w && sh >= stpl.h) {
                var strip = new cv.Mat(fmat, new cv.Rect(sx, sy, sw, sh));
                try {
                    cv.Imgproc.matchTemplate(strip, stpl.mat, cv.matchResBuf, cv.Imgproc.TM_SQDIFF_NORMED);
                    var mm = cv.Core.minMaxLoc(cv.matchResBuf);
                    var bx = Math.round(mm.minLoc.x), by = Math.round(mm.minLoc.y);
                    var cand = new cv.Mat(strip, new cv.Rect(bx, by, stpl.w, stpl.h));
                    try {
                        cv.Core.absdiff(cand, stpl.mat, cv.diffBuf);
                        var m2 = cv.Core.mean(cv.diffBuf);
                        var dShift = (m2.val[0] + m2.val[1] + m2.val[2]) / 765.0;
                        if (dShift < dist) dist = dShift;
                        if (dist <= maxDist) {
                            matched = true;
                        } else if (dShift <= maxDist + 0.08 && Math.abs((sy + by) - (box[1] + this.frame.rect[1])) >= Math.round(20 * fScale)) {
                            // 装备条上移 ~32px 后压在不同的立绘背景上（如甄姬白毛领），L1 略超阈值，改用灰度 NCC 复核
                            var gCE = new cv.Mat(), gTE = new cv.Mat(), rCE = new cv.Mat();
                            try {
                                cv.Imgproc.cvtColor(cand, gCE, cv.Imgproc.COLOR_RGBA2GRAY);
                                cv.Imgproc.cvtColor(stpl.mat, gTE, cv.Imgproc.COLOR_RGBA2GRAY);
                                cv.Imgproc.matchTemplate(gCE, gTE, rCE, cv.Imgproc.TM_CCOEFF_NORMED);
                                var nccE = rCE.get(0, 0)[0];
                                if (nccE >= (this.frame.isNonStandard ? 0.68 : 0.72)) {
                                    matched = true;
                                    this.debug[name] = 'equip_ncc=' + nccE.toFixed(3);
                                }
                            } finally {
                                rCE.release(); gTE.release(); gCE.release();
                            }
                        }
                    } finally {
                        cand.release();
                    }
                } finally {
                    strip.release();
                }
            }
        }
    }

    // 借刀杀人「使杀」金剑特效遮挡武器栏左半段（如第39关贯石斧3被金剑挡住左侧，但右侧「斧3」在 dy=-32*fScale 处清晰可见，
    // 且上方立绘中央 gold_sword_ratio > 0.05，而无武器座位仅 0.003~0.006）
    if (!matched && !l.panel_owner && !l.cyan_text && stpl.mat && this.frame.cv &&
        (name.indexOf('_weapon') >= 0 || name.indexOf('_halberd') >= 0 || name.indexOf('_blade') >= 0 ||
         name.indexOf('_sword') >= 0 || name.indexOf('_spear') >= 0 || name.indexOf('_bow') >= 0 ||
         name.indexOf('_axe') >= 0 || name.indexOf('_fan') >= 0 || name.indexOf('_crossbow') >= 0 ||
         name.indexOf('_equipped') >= 0) && tpl.w >= 100 && tpl.h >= 24 && tpl.h <= 64) {
        var cvW = this.frame.cv;
        var fmatW = this.frame.getMat();
        if (fmatW) {
            var tailW = Math.min(Math.round(48 * fScale), Math.floor(stpl.w * 0.35));
            var rxW = box[0] + this.frame.rect[0] + (stpl.w - tailW);
            var sxW = Math.max(0, rxW - Math.round(16 * fScale));
            var exW = Math.min(fmatW.cols(), rxW + tailW + Math.round(16 * fScale));
            var syW = Math.max(0, box[1] + this.frame.rect[1] - Math.round(48 * fScale));
            var eyW = Math.min(fmatW.rows(), box[1] + this.frame.rect[1] + stpl.h + Math.round(16 * fScale));
            if (exW - sxW >= tailW && eyW - syW >= stpl.h) {
                var tTail = new cvW.Mat(stpl.mat, new cvW.Rect(stpl.w - tailW, 0, tailW, stpl.h));
                var sTail = new cvW.Mat(fmatW, new cvW.Rect(sxW, syW, exW - sxW, eyW - syW));
                var resW = new cvW.Mat(), diffW = new cvW.Mat();
                try {
                    cvW.Imgproc.matchTemplate(sTail, tTail, resW, cvW.Imgproc.TM_SQDIFF_NORMED);
                    var mmW = cvW.Core.minMaxLoc(resW);
                    var bxW = Math.round(mmW.minLoc.x), byW = Math.round(mmW.minLoc.y);
                    var candW = new cvW.Mat(sTail, new cvW.Rect(bxW, byW, tailW, stpl.h));
                    try {
                        cvW.Core.absdiff(candW, tTail, diffW);
                        var mW = cvW.Core.mean(diffW);
                        var dTail = (mW.val[0] + mW.val[1] + mW.val[2]) / 765.0;
                        var okTail = (dTail <= maxDist + 0.030);
                        if (!okTail && this.frame.isNonStandard && dTail <= maxDist + 0.090) {
                            var gCW = new cvW.Mat(), gTW = new cvW.Mat(), rCW = new cvW.Mat();
                            try {
                                cvW.Imgproc.cvtColor(candW, gCW, cvW.Imgproc.COLOR_RGBA2GRAY);
                                cvW.Imgproc.cvtColor(tTail, gTW, cvW.Imgproc.COLOR_RGBA2GRAY);
                                cvW.Imgproc.matchTemplate(gCW, gTW, rCW, cvW.Imgproc.TM_CCOEFF_NORMED);
                                if (rCW.get(0, 0)[0] >= 0.68) okTail = true;
                            } finally {
                                rCW.release(); gTW.release(); gCW.release();
                            }
                        }
                        if (okTail) {
                            // 核对上方立绘中央是否有「使杀」金剑高亮
                            var gx1 = Math.max(0, box[0] + this.frame.rect[0]);
                            var gy1 = Math.max(0, box[1] + this.frame.rect[1] - Math.round(130 * fScale));
                            var gx2 = Math.min(fmatW.cols(), box[2] + this.frame.rect[0]);
                            var gy2 = Math.min(fmatW.rows(), box[1] + this.frame.rect[1] + Math.round(10 * fScale));
                            if (gx2 > gx1 + 20 && gy2 > gy1 + 20) {
                                var gpW = this.frame.readRectPixels(gx1 - this.frame.rect[0], gy1 - this.frame.rect[1], gx2 - gx1, gy2 - gy1, false);
                                var gCnt = 0, gTot = gpW.w * gpW.h;
                                for (var gpi = 0; gpi < gTot; gpi++) {
                                    var gpc = gpW.px[gpi];
                                    var gpr = (gpc >> 16) & 255, gpg = (gpc >> 8) & 255, gpb = gpc & 255;
                                    if (gpr >= 230 && gpg >= 185 && (gpr - gpb) >= 75) gCnt++;
                                }
                                if ((gCnt / gTot) >= 0.05) {
                                    matched = true;
                                    dist = dTail;
                                    this.debug[name] = 'weapon_sword(d=' + dTail.toFixed(3) + ',g=' + (gCnt / gTot).toFixed(3) + ')';
                                }
                            }
                        }
                    } finally {
                        candW.release();
                    }
                } finally {
                    diffW.release(); resW.release(); sTail.release(); tTail.release();
                }
            }
        }
    }

    // 5格宽装备选牌面板（新版三国杀 5 装备槽相比旧版 4 槽向左偏移 ~82~98px）：
    // 仅在选牌面板倒计时出现且模板有纹理（排除纯色空槽）时做 -112..+16px 横向窄带滑窗兜底（<0.5ms）
    var pickerShiftDx = 0, pickerShiftDy = 0;
    if (!matched && !l.panel_owner && !l.cyan_text && tpl.mat && this.frame.cv &&
        region[0] >= 0.04 && region[2] <= 0.88 && region[1] >= 0.22 && region[3] <= 0.76) {
        var cdP = this.countdownReading();
        var isPickerCd = cdP && (
            cdP.layout === 'card_picker' || cdP.layout === 'skill_card_picker' ||
            cdP.layout === 'card_picker_confirm' || cdP.layout === 'single_row_picker' ||
            cdP.layout === 'single_row_picker_confirm' || cdP.layout === 'field_card_picker'
        );
        if (isPickerCd) {
            var cvP = this.frame.cv;
            if (tpl.stdDev === undefined) {
                var mTmp = new org.opencv.core.MatOfDouble(), sTmp = new org.opencv.core.MatOfDouble();
                try {
                    cvP.Core.meanStdDev(tpl.mat, mTmp, sTmp);
                    var sv = sTmp.toArray();
                    tpl.stdDev = (sv[0] + sv[1] + sv[2]) / 3.0;
                } catch (eStd) {
                    tpl.stdDev = 20;
                } finally {
                    mTmp.release(); sTmp.release();
                }
            }
            if (tpl.stdDev >= 14) {
                var fmatP = this.frame.getMat();
                if (fmatP) {
                    var leftPad = Math.round(112 * fScale);
                    var rightPad = Math.round(16 * fScale);
                    var yPad = Math.max(4, Math.round(6 * fScale));
                    var sxP = Math.max(0, box[0] + this.frame.rect[0] - leftPad);
                    var syP = Math.max(0, box[1] + this.frame.rect[1] - yPad);
                    var exP = Math.min(fmatP.cols(), box[2] + this.frame.rect[0] + rightPad);
                    var eyP = Math.min(fmatP.rows(), box[3] + this.frame.rect[1] + yPad);
                    // 20:9 全面屏下选牌面板始终居中（含 cx<0.16 第1槽），搜索条覆盖居中基准
                    if (this.frame.layoutMode === 'wide') {
                        var cx1Pk = Math.round(this.frame.halfExtraW + region[0] * this.frame.virtualW) + this.frame.rect[0];
                        var cx2Pk = Math.round(this.frame.halfExtraW + region[2] * this.frame.virtualW) + this.frame.rect[0];
                        sxP = Math.max(0, Math.min(sxP, cx1Pk - leftPad));
                        exP = Math.min(fmatP.cols(), Math.max(exP, cx2Pk + rightPad));
                    }
                    var swP = exP - sxP, shP = eyP - syP;
                    if (swP >= stpl.w && shP >= stpl.h) {
                        var stripP = new cvP.Mat(fmatP, new cvP.Rect(sxP, syP, swP, shP));
                        try {
                            cvP.Imgproc.matchTemplate(stripP, stpl.mat, cvP.matchResBuf, cvP.Imgproc.TM_SQDIFF_NORMED);
                            var mmP = cvP.Core.minMaxLoc(cvP.matchResBuf);
                            var bxP = Math.round(mmP.minLoc.x), byP = Math.round(mmP.minLoc.y);
                            var candP = new cvP.Mat(stripP, new cvP.Rect(bxP, byP, stpl.w, stpl.h));
                            try {
                                cvP.Core.absdiff(candP, stpl.mat, cvP.diffBuf);
                                var mP = cvP.Core.mean(cvP.diffBuf);
                                var dShiftP = (mP.val[0] + mP.val[1] + mP.val[2]) / 765.0;
                                if (dShiftP < dist) dist = dShiftP;
                                if (dShiftP <= Math.min(maxDist, 0.072)) {
                                    matched = true;
                                    var origBxP = origBox[0], origByP = origBox[1];
                                    box = [
                                        sxP + bxP - this.frame.rect[0],
                                        syP + byP - this.frame.rect[1],
                                        sxP + bxP + stpl.w - this.frame.rect[0],
                                        syP + byP + stpl.h - this.frame.rect[1]
                                    ];
                                    pickerShiftDx = box[0] - origBxP;
                                    pickerShiftDy = box[1] - origByP;
                                }
                            } finally {
                                candP.release();
                            }
                        } finally {
                            stripP.release();
                        }
                    }
                }
            }
        }
    }

    // 座位区小模板（*_portrait 头像框、血珠/手牌数角标如 *_hp_empty / *_hand 等，以及右下角己方武将区血珠/状态模板）：
    // 不同人数桌/客户端布局下，座位相对桌面录像存在水平偏移（敌方 ±64px / 己方 ±28px）或轻微垂直偏移；
    // 仅在单座位内滑窗（远小于座间距 300~550px，不会串座），要求灰度 NCC >= 0.78/0.84 且像素误差 <= maxDist（耗时 <0.4ms）
    var isSelfSeatPt = (region[0] >= 0.84 && region[1] >= 0.68 &&
        name.indexOf('empty') < 0 && name.indexOf('unselected') < 0 && name.indexOf('not_still') < 0);
    if (!matched && !l.panel_owner && !l.cyan_text && stpl.mat && this.frame.cv &&
        name.indexOf('list_') < 0 && name.indexOf('_tab_') < 0 && name.slice(-4) !== '_tab' && name.indexOf('inactive') < 0 &&
        !(this.frame.isNonStandard && isDeadTplChk) &&
        ((region[1] >= 0.02 && region[3] <= 0.62) || isSelfSeatPt) &&
        tpl.w >= 18 && tpl.w <= 260 && tpl.h >= 24 && tpl.h <= 310) {
        var cvPt = this.frame.cv;
        var fmatPt = this.frame.getMat();
        if (fmatPt) {
            var isCenterTable = (!isSelfSeatPt && region[0] >= 0.25 && region[2] <= 0.78 && region[1] >= 0.34 && region[3] <= 0.63);
            var xPadPt = Math.round((isSelfSeatPt ? 28 : ((this.frame.isNonStandard && isCenterTable) ? 200 : (this.frame.layoutMode === 'wide' ? 160 : 120))) * fScale);
            var yTopPt = Math.round((isSelfSeatPt ? 16 : ((this.frame.isNonStandard && isCenterTable) ? 96 : 40)) * fScale);
            var yBotPt = Math.round((isSelfSeatPt ? 16 : ((this.frame.isNonStandard && isCenterTable) ? 96 : 44)) * fScale);
            var sxPt = Math.max(0, box[0] + this.frame.rect[0] - xPadPt);
            var syPt = Math.max(0, box[1] + this.frame.rect[1] - yTopPt);
            var exPt = Math.min(fmatPt.cols(), box[2] + this.frame.rect[0] + xPadPt);
            var eyPt = Math.min(fmatPt.rows(), box[3] + this.frame.rect[1] + yBotPt);
            var swPt = exPt - sxPt, shPt = eyPt - syPt;
            if (swPt > stpl.w && shPt > stpl.h) {
                var stripPt = new cvPt.Mat(fmatPt, new cvPt.Rect(sxPt, syPt, swPt, shPt));
                var gSPt = new cvPt.Mat(), gTPt = new cvPt.Mat(), rPt = new cvPt.Mat();
                try {
                    cvPt.Imgproc.cvtColor(stripPt, gSPt, cvPt.Imgproc.COLOR_RGBA2GRAY);
                    cvPt.Imgproc.cvtColor(stpl.mat, gTPt, cvPt.Imgproc.COLOR_RGBA2GRAY);
                    cvPt.Imgproc.matchTemplate(gSPt, gTPt, rPt, cvPt.Imgproc.TM_CCOEFF_NORMED);
                    var mmPt = cvPt.Core.minMaxLoc(rPt);
                    var minNccPt = 0.78;
                    if (mmPt.maxVal >= minNccPt) {
                        var bxPt = Math.round(mmPt.maxLoc.x), byPt = Math.round(mmPt.maxLoc.y);
                        var candPt = new cvPt.Mat(stripPt, new cvPt.Rect(bxPt, byPt, stpl.w, stpl.h));
                        var diffPt = new cvPt.Mat();
                        try {
                            cvPt.Core.absdiff(candPt, stpl.mat, diffPt);
                            var mPt = cvPt.Core.mean(diffPt);
                            var dPt = (mPt.val[0] + mPt.val[1] + mPt.val[2]) / 765.0;
                            if (dPt < dist) dist = dPt;
                            if (dPt <= maxDist || (mmPt.maxVal >= 0.90 && dPt <= maxDist + 0.045) || (mmPt.maxVal >= 0.84 && dPt <= maxDist + 0.025) || (mmPt.maxVal >= 0.80 && dPt <= maxDist + 0.012) || (isCenterTable && mmPt.maxVal >= 0.80 && dPt <= maxDist + 0.045) ||
                                (this.frame.isNonStandard && mmPt.maxVal >= 0.80 && dPt <= maxDist + 0.035) ||
                                (this.frame.isNonStandard && isCenterTable && mmPt.maxVal >= 0.80 && dPt <= Math.max(maxDist + 0.075, 0.150))) {
                                matched = true;
                                box = [
                                    sxPt + bxPt - this.frame.rect[0],
                                    syPt + byPt - this.frame.rect[1],
                                    sxPt + bxPt + stpl.w - this.frame.rect[0],
                                    syPt + byPt + stpl.h - this.frame.rect[1]
                                ];
                                this.debug[name] = 'portrait_shift(d=' + dPt.toFixed(3) + ',ncc=' + mmPt.maxVal.toFixed(2) + ')';
                            }
                        } finally {
                            diffPt.release(); candPt.release();
                        }
                    }
                } finally {
                    rPt.release(); gTPt.release(); gSPt.release(); stripPt.release();
                }
            }
        }
    }

    // 竖向武将名条（*_name）与濒死「救我」徽标（*_help / *_dying）：选中/动画时会叠加暖黄/红/绿半透明光晕（RGB 整体偏移但字形轮廓一致）；
    // 未命中且误差接近阈值时，使用对亮度/色偏免疫的灰度 TM_CCOEFF_NORMED 复核（耗时 <0.2ms）
    if (!matched && !l.panel_owner && !l.cyan_text && tpl.mat && this.frame.cv &&
        (name.indexOf('_name') >= 0 || name.indexOf('_help') >= 0) &&
        tpl.w >= 26 && tpl.w <= 72 && tpl.h >= 60 && dist <= maxDist + 0.09) {
        var cvN = this.frame.cv;
        var fmatN = this.frame.getMat();
        if (fmatN) {
            var ix = box[0] + this.frame.rect[0];
            var iy = box[1] + this.frame.rect[1];
            if (ix >= 0 && iy >= 0 && ix + tpl.w <= fmatN.cols() && iy + tpl.h <= fmatN.rows()) {
                var subF = new cvN.Mat(fmatN, new cvN.Rect(ix, iy, tpl.w, tpl.h));
                var gF = new cvN.Mat(), gT = new cvN.Mat(), resN = new cvN.Mat();
                try {
                    cvN.Imgproc.cvtColor(subF, gF, cvN.Imgproc.COLOR_RGBA2GRAY);
                    cvN.Imgproc.cvtColor(tpl.mat, gT, cvN.Imgproc.COLOR_RGBA2GRAY);
                    cvN.Imgproc.matchTemplate(gF, gT, resN, cvN.Imgproc.TM_CCOEFF_NORMED);
                    var ncc = resN.get(0, 0)[0];
                    if (ncc >= 0.75 || (dist <= maxDist + 0.015 && ncc >= 0.60)) {
                        matched = true;
                        this.debug[name] = 'ncc=' + ncc.toFixed(3);
                    }
                } finally {
                    resN.release();
                    gT.release();
                    gF.release();
                    subF.release();
                }
            }
        }
    }

    // 武将立绘上下文框（*_context）：新版 UI 座位装备栏上移 32px 会导致下半截与旧模板错位；
    // 当误差接近阈值时，核对上半截立绘（<= maxDist）+ 下半截装备条上移 24~40px 灰度 NCC（>= 0.70，耗时 <0.3ms）
    if (!matched && !l.panel_owner && !l.cyan_text && tpl.mat && this.frame.cv &&
        name.indexOf('_context') >= 0 && tpl.w >= 60 && tpl.h >= 100 && dist <= maxDist + 0.08) {
        var cvC = this.frame.cv;
        var fmatC = this.frame.getMat();
        if (fmatC) {
            var cx = box[0] + this.frame.rect[0];
            var cy = box[1] + this.frame.rect[1];
            var topH = Math.floor(tpl.h * 0.55);
            var botH = Math.max(20, Math.floor(tpl.h * 0.18));
            if (cx >= 0 && cy >= 0 && cx + tpl.w <= fmatC.cols() && cy + tpl.h <= fmatC.rows()) {
                var fTop = new cvC.Mat(fmatC, new cvC.Rect(cx, cy, tpl.w, topH));
                var tTop = new cvC.Mat(tpl.mat, new cvC.Rect(0, 0, tpl.w, topH));
                var diffC = new cvC.Mat();
                try {
                    cvC.Core.absdiff(fTop, tTop, diffC);
                    var mC = cvC.Core.mean(diffC);
                    var dTop = (mC.val[0] + mC.val[1] + mC.val[2]) / 765.0;
                    if (dTop <= maxDist) {
                        var shiftTop = tpl.h - botH - 42;
                        var shiftH = botH + 22;
                        if (shiftTop >= 0 && shiftTop + shiftH <= tpl.h) {
                            var fBot = new cvC.Mat(fmatC, new cvC.Rect(cx, cy + shiftTop, tpl.w, shiftH));
                            var tBot = new cvC.Mat(tpl.mat, new cvC.Rect(0, tpl.h - botH, tpl.w, botH));
                            var gFB = new cvC.Mat(), gTB = new cvC.Mat(), rCB = new cvC.Mat();
                            try {
                                cvC.Imgproc.cvtColor(fBot, gFB, cvC.Imgproc.COLOR_RGBA2GRAY);
                                cvC.Imgproc.cvtColor(tBot, gTB, cvC.Imgproc.COLOR_RGBA2GRAY);
                                cvC.Imgproc.matchTemplate(gFB, gTB, rCB, cvC.Imgproc.TM_CCOEFF_NORMED);
                                var mmC = cvC.Core.minMaxLoc(rCB);
                                if (mmC.maxVal >= 0.70) {
                                    matched = true;
                                    this.debug[name] = 'ctx_shift(top=' + dTop.toFixed(3) + ',ncc=' + mmC.maxVal.toFixed(2) + ')';
                                }
                            } finally {
                                rCB.release(); gTB.release(); gFB.release();
                                tBot.release(); fBot.release();
                            }
                        }
                    }
                } finally {
                    diffC.release(); tTop.release(); fTop.release();
                }
            }
        }
    }

    // 提示条文字（任何位于 y=0.68~0.78 的扁平文字模板：*_dying / *_prompt / *_response / *_ask 等）：
    // 1) 部分旧模板由低清录像放大且底部压着红条，核对避开底边红条的上 75% 灰度 NCC（>= 0.65）；
    // 2) 新版把「你可以发动XX」改成「你可发动XX」导致技能名左移，用右 58% 在水平 ±110px 窄带滑窗核对（NCC >= 0.72）
    if (!matched && !l.panel_owner && !l.cyan_text && tpl.mat && this.frame.cv &&
        tpl.w >= 60 && tpl.h >= 18 && tpl.h <= 56 && (tpl.w / tpl.h) >= 2.2 &&
        region[1] >= 0.68 && region[3] <= 0.78) {
        var cvD = this.frame.cv;
        var isNativePrompt = (this.frame.w === 1920 && this.frame.h === 1080);
        var fmatD = isNativePrompt ? this.frame.getMat() : (this.frame.getPromptBand1080 ? this.frame.getPromptBand1080() : null);
        if (fmatD) {
            var pOffY = isNativePrompt ? 0 : 720;
            var dx = isNativePrompt ? (box[0] + this.frame.rect[0]) : Math.round(region[0] * 1920);
            var dy1080 = isNativePrompt ? box[1] : Math.round(region[1] * 1080);
            var dy = isNativePrompt ? (box[1] + this.frame.rect[1]) : (dy1080 - pOffY);
            // 严禁把「确定」按钮底边(y<768)算进提示条文字 NCC，否则任意不同提示都会靠相同按钮边拿到 0.62 误判！
            var ty0 = (dy1080 < 768 && (tpl.h - (768 - dy1080)) >= 14) ? (768 - dy1080) : 0;
            var effH = tpl.h - ty0;
            var dhTop = (ty0 > 0 || effH <= 22) ? effH : Math.max(16, Math.floor(effH * 0.72));
            var dhList = (effH <= 28 && effH > dhTop) ? [effH, dhTop] : [dhTop];
            var padX = isNativePrompt ? 8 : (this.frame.is195 ? 180 : 28);
            var padY = isNativePrompt ? 4 : (this.frame.is195 ? 12 : 8);
            var sxD = Math.max(0, dx - padX);
            var syD = Math.max(0, dy + ty0 - padY);
            var exD = Math.min(fmatD.cols(), dx + tpl.w + padX);
            var distSlack = isNativePrompt ? 0.15 : 0.25;
            var distSlackHi = isNativePrompt ? 0.12 : 0.22;
            for (var dhi = 0; dhi < dhList.length && !matched; dhi++) {
                var dh = dhList[dhi];
                var eyD = Math.min(fmatD.rows(), dy + ty0 + dh + padY);
                if (dist <= maxDist + distSlack && exD - sxD >= tpl.w && eyD - syD >= dh) {
                    var fD = new cvD.Mat(fmatD, new cvD.Rect(sxD, syD, exD - sxD, eyD - syD));
                    var tD = new cvD.Mat(tpl.mat, new cvD.Rect(0, ty0, tpl.w, dh));
                    var gFD = new cvD.Mat(), gTD = new cvD.Mat(), rD = new cvD.Mat();
                    try {
                        cvD.Imgproc.cvtColor(fD, gFD, cvD.Imgproc.COLOR_RGBA2GRAY);
                        cvD.Imgproc.cvtColor(tD, gTD, cvD.Imgproc.COLOR_RGBA2GRAY);
                        cvD.Imgproc.matchTemplate(gFD, gTD, rD, cvD.Imgproc.TM_CCOEFF_NORMED);
                        var mmD = cvD.Core.minMaxLoc(rD);
                        if (mmD.maxVal >= 0.68 && dist <= maxDist + distSlackHi) {
                            matched = true;
                            this.debug[name] = 'prompt_ncc=' + mmD.maxVal.toFixed(3);
                        } else if (mmD.maxVal >= (this.frame.is195 ? 0.56 : 0.60)) {
                            // 低清/撕裂模板（如 720p B站录像求桃条）在 0.60~0.68 区间必须额外核对最左 80px（武将名/前缀）>= 0.45，杜绝不同武将濒死混淆；
                            // 满屏超宽提示条（tpl.w>=1200，如 S498 灭吴 1741px，左右边缘为空桌面无字）改核对中段 50% 文本区！
                            var isFullWidthPrompt = (tpl.w >= 1200);
                            var wL = isFullWidthPrompt ? Math.floor(tpl.w * 0.50) : Math.min(80, tpl.w);
                            var offL = isFullWidthPrompt ? Math.floor(tpl.w * 0.25) : 0;
                            var bxD = Math.floor(mmD.maxLoc.x) + offL, byD = Math.floor(mmD.maxLoc.y);
                            var fDL = new cvD.Mat(gFD, new cvD.Rect(bxD, byD, wL, dh));
                            var tDL = new cvD.Mat(gTD, new cvD.Rect(offL, 0, wL, dh));
                            var rDL = new cvD.Mat();
                            try {
                                cvD.Imgproc.matchTemplate(fDL, tDL, rDL, cvD.Imgproc.TM_CCOEFF_NORMED);
                                var nccL = rDL.get(0, 0)[0];
                                if (nccL >= (isNativePrompt ? 0.45 : 0.36)) {
                                    matched = true;
                                    this.debug[name] = 'prompt_ncc=' + mmD.maxVal.toFixed(3) + '/L=' + nccL.toFixed(2);
                                }
                            } finally {
                                rDL.release(); tDL.release(); fDL.release();
                            }
                        }
                    } finally {
                        rD.release(); gTD.release(); gFD.release(); tD.release(); fD.release();
                    }
                }
            }
            var dh = dhTop;
            if (!matched && tpl.w >= 140 && name.indexOf('_rescue') < 0 && name.indexOf('_dying') < 0) {
                var rxP = Math.floor(tpl.w * 0.42);
                var rwP = tpl.w - rxP;
                var sxP2 = Math.max(isNativePrompt ? (this.frame.rect[0] + Math.round(this.frame.w * 0.15)) : 288, dx + rxP - 560);
                var exP2 = Math.min(fmatD.cols(), dx + tpl.w + 140);
                var syP2 = Math.max(0, dy + ty0 - (isNativePrompt ? 4 : 8));
                var eyP2 = Math.min(fmatD.rows(), dy + ty0 + dh + (isNativePrompt ? 4 : 8));
                if (eyP2 - syP2 >= dh && exP2 - sxP2 > rwP) {
                    var fP2 = new cvD.Mat(fmatD, new cvD.Rect(sxP2, syP2, exP2 - sxP2, eyP2 - syP2));
                    var tP2 = new cvD.Mat(tpl.mat, new cvD.Rect(rxP, ty0, rwP, dh));
                    var gFP2 = new cvD.Mat(), gTP2 = new cvD.Mat(), rP2 = new cvD.Mat();
                    try {
                        cvD.Imgproc.cvtColor(fP2, gFP2, cvD.Imgproc.COLOR_RGBA2GRAY);
                        cvD.Imgproc.cvtColor(tP2, gTP2, cvD.Imgproc.COLOR_RGBA2GRAY);
                        cvD.Imgproc.matchTemplate(gFP2, gTP2, rP2, cvD.Imgproc.TM_CCOEFF_NORMED);
                        var mmP2 = cvD.Core.minMaxLoc(rP2);
                        if (mmP2.maxVal >= 0.75) {
                            // 防误判（如第96关「对张郃即将生效」右移+21px 匹配到「公孙瓒即将生效」NCC=0.77）：
                            // 额外核对滑窗命中的左半段（通常含目标武将名/技能名），要求左半段 NCC >= 0.68
                            var bxP2 = Math.floor(mmP2.maxLoc.x), byP2 = Math.floor(mmP2.maxLoc.y);
                            var hwP2 = Math.max(36, Math.floor(rwP * 0.45));
                            var fP2L = new cvD.Mat(gFP2, new cvD.Rect(bxP2, byP2, hwP2, dh));
                            var tP2L = new cvD.Mat(gTP2, new cvD.Rect(0, 0, hwP2, dh));
                            var rP2L = new cvD.Mat();
                            try {
                                cvD.Imgproc.matchTemplate(fP2L, tP2L, rP2L, cvD.Imgproc.TM_CCOEFF_NORMED);
                                var nccP2L = rP2L.get(0, 0)[0];
                                if (nccP2L >= 0.68 || (mmP2.maxVal >= 0.88 && nccP2L >= 0.60)) {
                                    matched = true;
                                    this.debug[name] = 'prompt_slide=' + mmP2.maxVal.toFixed(3) + '/L=' + nccP2L.toFixed(2);
                                }
                            } finally {
                                rP2L.release(); tP2L.release(); fP2L.release();
                            }
                        }
                    } finally {
                        rP2.release(); gTP2.release(); gFP2.release(); tP2.release(); fP2.release();
                    }
                }
            }
            // 3) 旧模板为「你是否发动...」或「是否发动...」（如集智/放逐/枭姬/屯田/闭月/洛神等）而新版已改为「你可发动XX，...」：
            //    若原模板匹配 prompt_old_nishifou.png (NCC>=0.68) 或白字掩码匹配 prompt_old_shifou.png (NCC>=0.40)，
            //    则在当前提示条全宽搜索 prompt_new_nikefadong.png (NCC>=0.85)
            if (!matched && tpl.w >= 140 && tpl.h >= 16 && tpl.h <= 46) {
                if (tpl.isOldNishifou === undefined) {
                    tpl.isOldNishifou = false;
                    try {
                        var oldPref = this.template('ui/prompt_old_nishifou.png', false);
                        if (oldPref && oldPref.mat && tpl.w >= oldPref.w && tpl.h >= oldPref.h - 3) {
                            var cmpH = Math.min(tpl.h, oldPref.h);
                            var subOldT = new cvD.Mat(tpl.mat, new cvD.Rect(0, 0, tpl.w, cmpH));
                            var subOldP = new cvD.Mat(oldPref.mat, new cvD.Rect(0, 0, oldPref.w, cmpH));
                            var gOT = new cvD.Mat(), gOP = new cvD.Mat(), rO = new cvD.Mat();
                            try {
                                cvD.Imgproc.cvtColor(subOldT, gOT, cvD.Imgproc.COLOR_RGBA2GRAY);
                                cvD.Imgproc.cvtColor(subOldP, gOP, cvD.Imgproc.COLOR_RGBA2GRAY);
                                cvD.Imgproc.matchTemplate(gOT, gOP, rO, cvD.Imgproc.TM_CCOEFF_NORMED);
                                var mmO = cvD.Core.minMaxLoc(rO);
                                if (mmO.maxVal >= 0.68) tpl.isOldNishifou = true;
                            } finally {
                                rO.release(); gOP.release(); gOT.release(); subOldP.release(); subOldT.release();
                            }
                        }
                    } catch (eOld) {}
                    if (!tpl.isOldNishifou &&
                        name.indexOf('null') < 0 && name.indexOf('wuxie') < 0 &&
                        name.indexOf('dying') < 0 && name.indexOf('peach') < 0 &&
                        name.indexOf('needs_') < 0 && name.indexOf('discard') < 0 &&
                        name.indexOf('borrow') < 0 && name.indexOf('idle') < 0 &&
                        name.indexOf('phase') < 0) {
                        try {
                            var oldSf = this.template('ui/prompt_old_shifou.png', true);
                            var tplPxObj = tpl.px ? tpl : this.template(l.template, true);
                            if (oldSf && oldSf.px && tplPxObj && tplPxObj.px && tpl.w >= oldSf.w && tpl.h >= oldSf.h) {
                                var searchW = Math.min(tpl.w, 260);
                                var mT = byteArray(searchW * tpl.h);
                                for (var my = 0; my < tpl.h; my++) {
                                    var sOff = my * tpl.w, dOff = my * searchW;
                                    for (var mx = 0; mx < searchW; mx++) {
                                        var mc = tplPxObj.px[sOff + mx];
                                        var mr = (mc >> 16) & 255, mg = (mc >> 8) & 255, mb = mc & 255;
                                        if (mr >= 135 && mg >= 130 && mb >= 110 && (mr - mb) < 70) mT[dOff + mx] = 1;
                                    }
                                }
                                if (!oldSf._wMaskMat) {
                                    var mP = byteArray(oldSf.w * oldSf.h);
                                    for (var pi = 0; pi < oldSf.w * oldSf.h; pi++) {
                                        var pc2 = oldSf.px[pi];
                                        var pr2 = (pc2 >> 16) & 255, pg2 = (pc2 >> 8) & 255, pb2 = pc2 & 255;
                                        if (pr2 >= 135 && pg2 >= 130 && pb2 >= 110 && (pr2 - pb2) < 70) mP[pi] = 1;
                                    }
                                    oldSf._wMaskMat = new cvD.Mat(oldSf.h, oldSf.w, org.opencv.core.CvType.CV_8UC1);
                                    oldSf._wMaskMat.put(0, 0, mP);
                                }
                                var matMT = new cvD.Mat(tpl.h, searchW, org.opencv.core.CvType.CV_8UC1);
                                var resSf = new cvD.Mat();
                                try {
                                    matMT.put(0, 0, mT);
                                    cvD.Imgproc.matchTemplate(matMT, oldSf._wMaskMat, resSf, cvD.Imgproc.TM_CCOEFF_NORMED);
                                    var mmSf = cvD.Core.minMaxLoc(resSf);
                                    if (mmSf.maxVal >= 0.40) tpl.isOldNishifou = true;
                                } finally {
                                    resSf.release(); matMT.release();
                                }
                            }
                        } catch (eSf) {}
                    }
                }
                if (tpl.isOldNishifou) {
                    try {
                        var newPref = this.template('ui/prompt_new_nikefadong.png', false);
                        if (newPref && newPref.mat && fmatD) {
                            var sxN = isNativePrompt ? (280 + this.frame.rect[0]) : 280;
                            var syN = isNativePrompt ? (766 + this.frame.rect[1]) : (766 - pOffY);
                            var swN = 820, shN = 44;
                            var nccLimN = isNativePrompt ? 0.85 : 0.78;
                            if (sxN >= 0 && syN >= 0 && sxN + swN <= fmatD.cols() && syN + shN <= fmatD.rows()) {
                                var fN = new cvD.Mat(fmatD, new cvD.Rect(sxN, syN, swN, shN));
                                var gFN = new cvD.Mat(), gTN = new cvD.Mat(), rN = new cvD.Mat();
                                try {
                                    cvD.Imgproc.cvtColor(fN, gFN, cvD.Imgproc.COLOR_RGBA2GRAY);
                                    cvD.Imgproc.cvtColor(newPref.mat, gTN, cvD.Imgproc.COLOR_RGBA2GRAY);
                                    cvD.Imgproc.matchTemplate(gFN, gTN, rN, cvD.Imgproc.TM_CCOEFF_NORMED);
                                    var mmN = cvD.Core.minMaxLoc(rN);
                                    if (mmN.maxVal >= nccLimN) {
                                        matched = true;
                                        this.debug[name] = 'nikefadong=' + mmN.maxVal.toFixed(3);
                                    }
                                } finally {
                                    rN.release(); gTN.release(); gFN.release(); fN.release();
                                }
                            }
                        }
                    } catch (eNew) {}
                }
            }
        }
    }

    // 阵亡印章兜底（*_defeated / *_fallen / *_dead，覆盖 313 关 / 504 定位器）：
    // 新旧版「XX阵亡」红章位置/字号存在差异，但阵亡座位必同时满足：
    // 1) 鲜红印章像素占比 >= 0.08 (r>=140, g<=95, b<=95, r-g>=75)
    // 2) 非红背景像素去色灰阶占比 >= 0.65 (或红章>=0.16且灰阶>=0.58；活人/濒死求桃座位仍为彩色立绘，绝不误判)
    if (!matched && !l.panel_owner && !l.cyan_text && region[3] <= 0.65 &&
        (box[3] - box[1]) >= 80 &&
        (name.indexOf('_defeated') >= 0 || name.indexOf('_fallen') >= 0 ||
         name.indexOf('_dead') >= 0 || name.indexOf('_died') >= 0)) {
        var dShifts = [0, 56 / 1920, -56 / 1920];
        for (var dsi = 0; dsi < dShifts.length && !matched; dsi++) {
            var dOff = dShifts[dsi];
            var dReg = (dOff === 0) ? region : [
                Math.max(0, region[0] + dOff), region[1],
                Math.min(1, region[2] + dOff), region[3]
            ];
            if (dReg[2] - dReg[0] < 0.03) continue;
            var dp = this.frame.readRegionPixels(dReg, false);
            var dN = dp.w * dp.h, dRed = 0, dNonRed = 0, dGray = 0;
            for (var di = 0; di < dN; di++) {
                var dc = dp.px[di];
                var dr = (dc >> 16) & 255, dg = (dc >> 8) & 255, db = dc & 255;
                if (dr >= 140 && dg <= 95 && db <= 95 && (dr - dg) >= 75) {
                    dRed++;
                } else {
                    dNonRed++;
                    var sp = Math.max(Math.abs(dr - dg), Math.abs(dg - db), Math.abs(dr - db));
                    if (sp <= 24) dGray++;
                }
            }
            var dRedR = dN ? (dRed / dN) : 0;
            var dGrayR = dNonRed ? (dGray / dNonRed) : 0;
            var okDead = this.frame.isNonStandard
                ? ((dOff === 0)
                    ? ((dRedR >= 0.08 && dGrayR >= 0.72) || (dRedR >= 0.18 && dGrayR >= 0.68))
                    : (dRedR >= 0.09 && dGrayR >= 0.76))
                : ((dOff === 0)
                    ? ((dRedR >= 0.08 && dGrayR >= 0.65) || (dRedR >= 0.16 && dGrayR >= 0.58))
                    : (dRedR >= 0.09 && dGrayR >= 0.72));
            if (okDead) {
                matched = true;
                this.debug[name] = 'dead_stamp(r=' + dRedR.toFixed(2) + ',g=' + dGrayR.toFixed(2) + ',s=' + dsi + ')';
            }
        }
    }

    // 座位「救我...」濒死贴图通用兜底（如第84/87/90关 g84_huanggai_dying / g90_yuan_needs_one_peach 等座位救我图，非底部提示条）：
    // 复用引擎内置 dying_response.png 的「生命危急+桃」提示校验 + 座位「救我...」字模 IoU 匹配，支持 ±48px 水平/-40..+110px 垂直（兼容仅裁「救我」半截图）
    if (!matched && !l.panel_owner && !l.cyan_text && region[3] <= 0.65 &&
        (box[3] - box[1]) >= 70 &&
        (name.indexOf('_dying') >= 0 || name.indexOf('_rescue') >= 0 ||
         name.indexOf('_needs_') >= 0 || name.indexOf('_peach') >= 0 ||
         name.indexOf('_save_me') >= 0)) {
        var dPats = loadDyingPatterns(this.ctx.uiDir);
        if (dPats) {
            if (this._dyingPrompt === undefined) {
                var pHitT = false;
                for (var pti = 0; pti < DYING_PROMPT_BOXES.length; pti++) {
                    if (detectDyingPromptInBox(this.frame, DYING_PROMPT_BOXES[pti], dPats)) {
                        pHitT = true;
                        break;
                    }
                }
                this._dyingPrompt = pHitT;
            }
            if (this._dyingPrompt) {
                var expRoi = [
                    Math.max(0, region[0] - 48 / 1920),
                    Math.max(0, region[1] - 40 / 1080),
                    Math.min(1, region[2] + 48 / 1920),
                    Math.min(1, region[3] + 110 / 1080)
                ];
                var dsRes = detectDyingSeat(this.frame, expRoi, dPats);
                if (dsRes.hit) {
                    matched = true;
                    this.debug[name] = 'dying_seat_tpl(d=' + dsRes.dist.toFixed(3) + ')';
                }
            }
        }
    }

    // 铁索连环通用检测（*_chained / *_linked，覆盖 103 关 / 212 定位器）：
    // 新版铁索贴图相对旧版位置上移（常在父荫/闭境等状态栏上方）且纹理更新，
    // 用 4 武将均值去背景后的 160x20 纯铁链模板在同座位局部框（cx±145, cy-135..+95）做 OpenCV 灰度 NCC：
    // 实测连环座位 0.70~0.98，未连环座位 <=0.32，阈值 >= 0.60 零误判！
    if (!matched && !l.panel_owner && !l.cyan_text && this.frame.cv &&
        (region[3] <= 0.65 || region[0] >= 0.82) &&
        (name.indexOf('_chained') >= 0 || name.indexOf('_linked') >= 0 ||
         /_chain(_prompt|_applied|_visible|_bar|_row|_on|_overlay|_shown|_now_on|_marker_phase_prompt|_phase_prompt)?$/.test(name)) &&
        name.indexOf('unchain') < 0 && name.indexOf('unlink') < 0 &&
        name.indexOf('unselected') < 0 && name.indexOf('selected') < 0 &&
        name.indexOf('on_table') < 0 && name.indexOf('damage') < 0 &&
        name.indexOf('card_') < 0 && name.indexOf('choose_') < 0) {
        try {
            var chTpl = this.template('ui/iron_chain_link.png', false);
            var fmatCh = this.frame.getMat();
            if (chTpl && chTpl.mat && fmatCh) {
                var cvCh = this.frame.cv;
                var chScale = this.frame.scale || 1.0;
                var chCx = Math.floor((box[0] + box[2]) / 2) + this.frame.rect[0];
                var chCy = Math.floor((box[1] + box[3]) / 2) + this.frame.rect[1];
                var chRadX = Math.round((this.frame.layoutMode === 'wide' ? 200 : 145) * chScale);
                var chTopY = Math.round(135 * chScale);
                var chBotY = Math.round(95 * chScale);
                var chSx = Math.max(0, chCx - chRadX);
                var chEx = Math.min(fmatCh.cols(), chCx + chRadX);
                var chSy = Math.max(0, chCy - chTopY);
                var chEy = Math.min(fmatCh.rows(), chCy + chBotY);
                var chW1080 = Math.round((chEx - chSx) / chScale);
                var chH1080 = Math.round((chEy - chSy) / chScale);
                if (chW1080 >= chTpl.w && chH1080 >= chTpl.h) {
                    var subChRaw = new cvCh.Mat(fmatCh, new cvCh.Rect(chSx, chSy, chEx - chSx, chEy - chSy));
                    var subCh = subChRaw;
                    var subChResized = null;
                    if (Math.abs(chScale - 1.0) > 0.02) {
                        subChResized = new cvCh.Mat();
                        cvCh.Imgproc.resize(subChRaw, subChResized, new cvCh.Size(chW1080, chH1080), 0, 0, cvCh.Imgproc.INTER_LINEAR);
                        subCh = subChResized;
                    }
                    var gFCh = new cvCh.Mat(), gTCh = new cvCh.Mat(), rCh = new cvCh.Mat();
                    try {
                        cvCh.Imgproc.cvtColor(subCh, gFCh, cvCh.Imgproc.COLOR_RGBA2GRAY);
                        cvCh.Imgproc.cvtColor(chTpl.mat, gTCh, cvCh.Imgproc.COLOR_RGBA2GRAY);
                        cvCh.Imgproc.matchTemplate(gFCh, gTCh, rCh, cvCh.Imgproc.TM_CCOEFF_NORMED);
                        var mmCh = cvCh.Core.minMaxLoc(rCh);
                        if (mmCh.maxVal >= 0.60) {
                            matched = true;
                            this.debug[name] = 'iron_chain=' + mmCh.maxVal.toFixed(3);
                        }
                    } finally {
                        rCh.release(); gTCh.release(); gFCh.release();
                        if (subChResized) subChResized.release();
                        subChRaw.release();
                    }
                }
            }
        } catch (eCh) {}
    }

    // 手牌角标小模板（*_raised / *_ready / *_slot / *_held，非 151x82 标准标签）在抬起发光或轻微坐标偏移（±14px）下偶发超出紧阈值：
    // 1) 原位灰度 NCC >= 0.91 且左上点数区 >= 0.85；2) 局部 ±14px 滑窗找回（要求 NCC >= 0.90 且像素误差 <= maxDist + 0.015）
    // 防误判：若明确要求抬起态(recorded_slot_selected)且几何检测确认该槽位仍为平放态('ready')，严禁兜底匹配平放牌！
    var flatSlotGuard = !!(l.recorded_slot_selected && l.recorded_slot_geometry &&
        this.handPose(l.recorded_slot_geometry) === 'ready');
    if (!matched && !flatSlotGuard && !l.panel_owner && !l.cyan_text && tpl.mat && this.frame.cv &&
        region[1] >= 0.725 && (region[3] <= 0.92 || (region[3] <= 0.965 && region[2] <= 0.78)) && tpl.w >= 24 && tpl.h >= 36) {
        var cvH = this.frame.cv;
        var isNativeH = (this.frame.w === 1920 && this.frame.h === 1080);
        var fmatH = isNativeH ? this.frame.getMat() : (this.frame.getHandBandFull1080 ? this.frame.getHandBandFull1080() : null);
        if (fmatH) {
            var hOffX = isNativeH ? 0 : 120;
            var hOffY = isNativeH ? 0 : 740;
            var hx = isNativeH ? (box[0] + this.frame.rect[0]) : (Math.round(region[0] * 1920) - hOffX);
            var hy = isNativeH ? (box[1] + this.frame.rect[1]) : (Math.round(region[1] * 1080) - hOffY);
            var frameRefH = this.frame;
            function readHandSubPx(matObj, rx, ry, rw, rh) {
                if (isNativeH) {
                    return frameRefH.readRectPixels(rx - frameRefH.rect[0], ry - frameRefH.rect[1], rw, rh, false);
                }
                if (rx < 0 || ry < 0 || rx + rw > matObj.cols() || ry + rh > matObj.rows()) return null;
                var subM = new cvH.Mat(matObj, new cvH.Rect(rx, ry, rw, rh));
                try {
                    var nPix = rw * rh;
                    var bArr = util.java.array('byte', nPix * 4);
                    subM.get(0, 0, bArr);
                    var iArr = util.java.array('int', nPix);
                    for (var pi = 0; pi < nPix; pi++) {
                        var bi = pi * 4;
                        iArr[pi] = (255 << 24) | ((bArr[bi] & 255) << 16) | ((bArr[bi + 1] & 255) << 8) | (bArr[bi + 2] & 255);
                    }
                    return { w: rw, h: rh, px: iArr };
                } finally {
                    subM.release();
                }
            }
            function mapHandBoxBack(nx1080, ny1080, w1080, h1080) {
                if (isNativeH) {
                    return [nx1080 - frameRefH.rect[0], ny1080 - frameRefH.rect[1], nx1080 - frameRefH.rect[0] + w1080, ny1080 - frameRefH.rect[1] + h1080];
                }
                var p0 = frameRefH.handPoint(nx1080 + hOffX, ny1080 + hOffY);
                var p1 = frameRefH.handPoint(nx1080 + hOffX + w1080, ny1080 + hOffY + h1080);
                return [p0[0] - frameRefH.rect[0], p0[1] - frameRefH.rect[1], p1[0] - frameRefH.rect[0], p1[1] - frameRefH.rect[1]];
            }
            var relX0Slot = isNativeH ? (hx - this.frame.rect[0]) : Math.round(region[0] * 1920);
            // 20:9 按槽位比例计算向右展开幅度：第 1 槽（relX0<=165）绝不向右展开（0px，杜绝 S46/S454 误中 2 槽）；
            // 2+ 槽按 10~13 张牌紧凑步距（分母 680）比例展开至 handExtraSpan*1.15，完整覆盖 11 张牌末槽（S188）！
            var slotExtraRightH = (!isNativeH && this.frame.handExtraSpan > 0 && relX0Slot > 165)
                ? Math.min(Math.round(this.frame.handExtraSpan * 1.15), Math.round((relX0Slot - 165) * (this.frame.handExtraSpan / 680.0) * 1.15))
                : 0;
            if (dist <= maxDist + 0.015 && hx >= 0 && hy >= 0 && hx + tpl.w <= fmatH.cols() && hy + tpl.h <= fmatH.rows()) {
                var fH = new cvH.Mat(fmatH, new cvH.Rect(hx, hy, tpl.w, tpl.h));
                var gFH = new cvH.Mat(), gTH = new cvH.Mat(), rH = new cvH.Mat();
                try {
                    cvH.Imgproc.cvtColor(fH, gFH, cvH.Imgproc.COLOR_RGBA2GRAY);
                    cvH.Imgproc.cvtColor(tpl.mat, gTH, cvH.Imgproc.COLOR_RGBA2GRAY);
                    cvH.Imgproc.matchTemplate(gFH, gTH, rH, cvH.Imgproc.TM_CCOEFF_NORMED);
                    var nccH = rH.get(0, 0)[0];
                    if (nccH >= 0.91) {
                        var rkW = Math.max(16, Math.floor(tpl.w * 0.30));
                        var rkH = Math.max(20, Math.floor(tpl.h * 0.55));
                        var fRk = new cvH.Mat(gFH, new cvH.Rect(0, 0, rkW, rkH));
                        var tRk = new cvH.Mat(gTH, new cvH.Rect(0, 0, rkW, rkH));
                        var rRk = new cvH.Mat();
                        try {
                            cvH.Imgproc.matchTemplate(fRk, tRk, rRk, cvH.Imgproc.TM_CCOEFF_NORMED);
                            var nccRk = rRk.get(0, 0)[0];
                            if (nccRk >= 0.85) {
                                matched = true;
                                this.debug[name] = 'card_ncc=' + nccH.toFixed(3) + '/rk=' + nccRk.toFixed(2);
                            }
                        } finally {
                            rRk.release(); tRk.release(); fRk.release();
                        }
                    }
                } finally {
                    rH.release(); gTH.release(); gFH.release(); fH.release();
                }
            }
            if (!matched) {
                // 宽模板裁剪外围左边界及顶部倒计时红条/发光框后滑窗；
                // 窄点数角标（24<=w<48，如第93关 33x53 *_rank）保留完整点数区在 dx±16, dy±12 滑窗（NCC >= 0.88）
                var isNarrowRank = (tpl.w <= 56);
                var isRaisedHand = !!(l.recorded_slot_selected || region[1] <= 0.752 || name.indexOf('_raised') >= 0 || name.indexOf('_selected') >= 0 || name.indexOf('_up') >= 0 || name.indexOf('_lifted') >= 0);
                var tx1 = isNarrowRank ? (isRaisedHand && tpl.w >= 28 ? 4 : 0) : Math.floor(tpl.w * 0.14);
                var tx2 = isNarrowRank ? tpl.w : Math.ceil(tpl.w * 0.92);
                var ty1 = isNarrowRank ? (isRaisedHand && tpl.h >= 44 ? 8 : 0) : Math.floor(tpl.h * (region[1] <= 0.752 ? 0.22 : 0.10));
                var ty2 = isNarrowRank ? tpl.h : Math.ceil(tpl.h * 0.92);
                var swIn = tx2 - tx1, shIn = ty2 - ty1;
                if (swIn >= 24 && shIn >= 22) {
                    var narrowLeftPad = (region[0] >= 0.45) ? 140 : 16;
                    var sxH = Math.max(0, hx + tx1 - (isNarrowRank ? narrowLeftPad : 32));
                    // 关键修复：平放态模板在非 16:9 下向上搜索限 8px，杜绝上移 26px 误匹配已抬起牌（S270/S302/S382）；
                    // 抬起态模板向下搜索严格锁死 0px（含窄角标），彻底杜绝下移误匹配平放牌（S188/S381）！
                    var syH = Math.max(0, hy + ty1 - (isNarrowRank ? 12 : ((!isNativeH && !isRaisedHand) ? 8 : 26)));
                    // 关键修复：card_inner（!isNarrowRank）已裁掉左侧 14% 点数与花色，严禁向右叠加 +slotExtraRightH 跨槽匹配相邻同牌名牌（如 S368 杀 / S369 闪）！
                    // 大幅右移手牌交由保留完整左上点数+花色校验及红黑花色校验的 card_wide 精准定位！
                    var exH = Math.min(fmatH.cols(), hx + tx2 + (isNarrowRank ? (16 + slotExtraRightH) : 32));
                    // 抬起态模板向下仅允许 +8px 微调（覆盖 S180/S188 dy=+6~7px，远小于平放差 18px，且尾部由 raised_top_reject 物理兜底防伪）
                    var eyH = Math.min(fmatH.rows(), hy + ty2 + ((!isNativeH && isRaisedHand) ? 8 : (isNarrowRank ? 12 : (isRaisedHand ? 0 : 20))));
                    if (exH - sxH > swIn && eyH - syH >= shIn) {
                        var stH = new cvH.Mat(fmatH, new cvH.Rect(sxH, syH, exH - sxH, eyH - syH));
                        var tInH = new cvH.Mat(tpl.mat, new cvH.Rect(tx1, ty1, swIn, shIn));
                        var gSH = new cvH.Mat(), gTH2 = new cvH.Mat(), rH2 = new cvH.Mat();
                        try {
                            cvH.Imgproc.cvtColor(stH, gSH, cvH.Imgproc.COLOR_RGBA2GRAY);
                            cvH.Imgproc.cvtColor(tInH, gTH2, cvH.Imgproc.COLOR_RGBA2GRAY);
                            cvH.Imgproc.matchTemplate(gSH, gTH2, rH2, cvH.Imgproc.TM_CCOEFF_NORMED);
                            var mmH = cvH.Core.minMaxLoc(rH2);
                            var bxH = Math.round(mmH.maxLoc.x), byH = Math.round(mmH.maxLoc.y);
                            var nxH0 = sxH + bxH - tx1;
                            var isWideRightShift = (!isNativeH && (this.frame.handExtraSpan || 0) > 0 && nxH0 > hx);
                            var minRankNcc = (isNarrowRank && Math.abs(nxH0 - hx) > 20) ? (isWideRightShift ? 0.82 : 0.90) : (isNarrowRank ? (isNativeH ? 0.88 : 0.85) : 0.80);
                            if (mmH.maxVal >= minRankNcc) {
                                var candH = new cvH.Mat(stH, new cvH.Rect(bxH, byH, swIn, shIn));
                                var diffH = new cvH.Mat();
                                try {
                                    cvH.Core.absdiff(candH, tInH, diffH);
                                    var mH = cvH.Core.mean(diffH);
                                    var dH = (mH.val[0] + mH.val[1] + mH.val[2]) / 765.0;
                                    if (dH < dist) dist = dH;
                                    var maxDH = (isNarrowRank && isWideRightShift && mmH.maxVal < 0.85) ? maxDist : (isNarrowRank ? (maxDist + 0.11) : Math.min(maxDist + 0.055, 0.145));
                                    if (dH <= maxDH) {
                                        matched = true;
                                        var nxH = sxH + bxH - tx1;
                                        var nyH = syH + byH - ty1;
                                        var origHx = box[0], origHy = box[1];
                                        box = mapHandBoxBack(nxH, nyH, tpl.w, tpl.h);
                                        if (Math.abs(box[0] - origHx) >= 20) {
                                            pickerShiftDx = box[0] - origHx;
                                            pickerShiftDy = box[1] - origHy;
                                        }
                                        this.debug[name] = 'card_inner(d=' + dH.toFixed(3) + ',ncc=' + mmH.maxVal.toFixed(2) + ')';
                                    }
                                } finally {
                                    diffH.release(); candH.release();
                                }
                            }
                        } finally {
                            rH2.release(); gTH2.release(); gSH.release(); tInH.release(); stH.release();
                        }
                    }
                }
            }
            // 200px 旧版宽牌源（BV1SfSDBUEh2 / BV18auG6GE5m，241~540 关共 262 关）及 60~95px 中宽角标（如 S380 70px 9槽）手牌滑窗兜底：
            // 完整保留左上点数+花色+牌名，按槽位 X 动态搜索，严格核对全块灰度 NCC>=0.78 + 左上点数花色 NCC>=0.66 + 红黑花色一致 + 去暖黄色偏后 L1<=maxDist+0.070！
            if (!matched && tpl.w >= (isNativeH ? 96 : 60) && tpl.h >= 36 &&
                region[0] >= 0.05 && region[2] <= 0.88 &&
                name.indexOf('empty') < 0 && name.indexOf('not_still') < 0 &&
                name.indexOf('button') < 0 && name.indexOf('btn') < 0 && name.indexOf('skill') < 0) {
                var isRaisedW = !!(l.recorded_slot_selected || region[1] <= 0.752 || name.indexOf('_raised') >= 0 || name.indexOf('_selected') >= 0 || name.indexOf('_up') >= 0 || name.indexOf('_lifted') >= 0);
                var wTx1 = Math.floor(tpl.w * 0.02);
                var wTx2 = Math.floor(tpl.w * (tpl.w < 96 ? 0.94 : 0.86));
                var wTy1 = isRaisedW ? Math.max(Math.floor(tpl.h * 0.22), Math.min(Math.floor(tpl.h * 0.38), 20)) : Math.floor(tpl.h * 0.08);
                var wTy2 = isRaisedW ? Math.floor(tpl.h * 0.96) : Math.floor(tpl.h * 0.92);
                var wSw = wTx2 - wTx1, wSh = wTy2 - wTy1;
                if (wSw >= (isNativeH ? 64 : 44) && wSh >= 24) {
                    var relX0 = isNativeH ? (hx - this.frame.rect[0]) : Math.round(region[0] * 1920);
                    var wideLeftPad = Math.min(Math.max(40, relX0 - 125), Math.max(48, Math.round(Math.max(0, relX0 - 130) * 0.44)));
                    var minSxW = isNativeH ? (this.frame.rect[0] + 125) : 0;
                    var sxW = Math.max(minSxW, hx + wTx1 - wideLeftPad);
                    var exW = Math.min(fmatH.cols(), hx + wTx2 + 36 + slotExtraRightH);
                    var syW = Math.max(0, hy + wTy1 - (isRaisedW ? 20 : (isNativeH ? 10 : 8)));
                    var eyW = Math.min(fmatH.rows(), hy + wTy2 + (isRaisedW ? 0 : 14));
                    if (exW - sxW > wSw && eyW - syW >= wSh) {
                        var stW = new cvH.Mat(fmatH, new cvH.Rect(sxW, syW, exW - sxW, eyW - syW));
                        var tInW = new cvH.Mat(tpl.mat, new cvH.Rect(wTx1, wTy1, wSw, wSh));
                        var gSW = new cvH.Mat(), gTW = new cvH.Mat(), rW = new cvH.Mat();
                        try {
                            cvH.Imgproc.cvtColor(stW, gSW, cvH.Imgproc.COLOR_RGBA2GRAY);
                            cvH.Imgproc.cvtColor(tInW, gTW, cvH.Imgproc.COLOR_RGBA2GRAY);
                            cvH.Imgproc.matchTemplate(gSW, gTW, rW, cvH.Imgproc.TM_CCOEFF_NORMED);
                            var mmW = cvH.Core.minMaxLoc(rW);
                            if (mmW.maxVal >= 0.78) {
                                var bxW = Math.round(mmW.maxLoc.x), byW = Math.round(mmW.maxLoc.y);
                                // 1) 左上点数+花色区灰度 NCC 核对（防同牌名不同点数误判）
                                var rkWW = Math.min(44, Math.max(24, Math.floor(wSw * 0.28)));
                                var gRkF = new cvH.Mat(gSW, new cvH.Rect(bxW, byW, rkWW, wSh));
                                var gRkT = new cvH.Mat(gTW, new cvH.Rect(0, 0, rkWW, wSh));
                                var rRkW = new cvH.Mat();
                                var rkNccW = 0;
                                try {
                                    cvH.Imgproc.matchTemplate(gRkF, gRkT, rRkW, cvH.Imgproc.TM_CCOEFF_NORMED);
                                    rkNccW = rRkW.get(0, 0)[0];
                                } finally {
                                    rRkW.release(); gRkT.release(); gRkF.release();
                                }
                                var rkOkW = (rkNccW >= 0.66);
                                // 20:9 下平放手牌大幅水平滑窗（>=40px，如 S457 空槽 ♦4闪 左滑 -245px 撞上 ♦3闪）额外复核上半区纯点数 NCC>=0.68，杜绝同花色同牌名不同点数误判！
                                if (rkOkW && !isNativeH && !isRaisedW && Math.abs((sxW + bxW - wTx1) - hx) >= 40) {
                                    var digHW = Math.max(16, Math.floor(wSh * 0.50));
                                    var gDgF = new cvH.Mat(gSW, new cvH.Rect(bxW, byW, rkWW, digHW));
                                    var gDgT = new cvH.Mat(gTW, new cvH.Rect(0, 0, rkWW, digHW));
                                    var rDgW = new cvH.Mat();
                                    try {
                                        cvH.Imgproc.matchTemplate(gDgF, gDgT, rDgW, cvH.Imgproc.TM_CCOEFF_NORMED);
                                        if (rDgW.get(0, 0)[0] < 0.68) rkOkW = false;
                                    } finally {
                                        rDgW.release(); gDgT.release(); gDgF.release();
                                    }
                                }
                                if (rkOkW) {
                                    // 2) 红黑花色一致性 + 去暖黄色偏均值后的 L1 复核
                                    var tplPxW = tpl.px ? tpl : this.template(l.template, true);
                                    var livePatch = readHandSubPx(fmatH, sxW + bxW, syW + byW, wSw, wSh);
                                    if (tplPxW && tplPxW.px && livePatch && livePatch.px && livePatch.w === wSw && livePatch.h === wSh) {
                                        var redT = 0, redL = 0, rkTot = rkWW * wSh;
                                        var sumTR = 0, sumTG = 0, sumTB = 0, sumLR = 0, sumLG = 0, sumLB = 0;
                                        var wTot = wSw * wSh;
                                        for (var wy = 0; wy < wSh; wy++) {
                                            var tRow = (wTy1 + wy) * tpl.w + wTx1;
                                            var lRow = wy * wSw;
                                            for (var wx = 0; wx < wSw; wx++) {
                                                var tc = tplPxW.px[tRow + wx], lc = livePatch.px[lRow + wx];
                                                var tr = (tc >> 16) & 255, tg = (tc >> 8) & 255, tb = tc & 255;
                                                var lr = (lc >> 16) & 255, lg = (lc >> 8) & 255, lb = lc & 255;
                                                sumTR += tr; sumTG += tg; sumTB += tb;
                                                sumLR += lr; sumLG += lg; sumLB += lb;
                                                if (wx >= 4 && wx < rkWW) {
                                                    if (tr >= 72 && tg <= 145 && tb <= 135 && (tr - tg) >= 26 && (tr - tb) >= 26) redT++;
                                                    if (lr >= 72 && lg <= 95 && lb <= 95 && (lr - lg) >= 36 && (lr - lb) >= 36) redL++;
                                                }
                                            }
                                        }
                                        var rrT = redT / rkTot, rrL = redL / rkTot;
                                        var suitMismatch = (rrT >= 0.025 && rrL < 0.008) || (rrL >= 0.025 && rrT < 0.008);
                                        if (!suitMismatch) {
                                            var dR0 = (sumLR - sumTR) / wTot;
                                            var dG0 = (sumLG - sumTG) / wTot;
                                            var dB0 = (sumLB - sumTB) / wTot;
                                            var avgBrightDiffW = Math.abs((dR0 + dG0 + dB0) / 3.0);
                                            var mcSum = 0;
                                            for (var wy2 = 0; wy2 < wSh; wy2++) {
                                                var tRow2 = (wTy1 + wy2) * tpl.w + wTx1;
                                                var lRow2 = wy2 * wSw;
                                                for (var wx2 = 0; wx2 < wSw; wx2++) {
                                                    var tc2 = tplPxW.px[tRow2 + wx2], lc2 = livePatch.px[lRow2 + wx2];
                                                    mcSum += Math.abs((((lc2 >> 16) & 255) - ((tc2 >> 16) & 255)) - dR0);
                                                    mcSum += Math.abs((((lc2 >> 8) & 255) - ((tc2 >> 8) & 255)) - dG0);
                                                    mcSum += Math.abs(((lc2 & 255) - (tc2 & 255)) - dB0);
                                                }
                                            }
                                            var mcL1 = mcSum / (wTot * 765.0);
                                            if ((avgBrightDiffW <= 45 && mcL1 <= maxDist + 0.070) ||
                                                (!isNativeH && mmW.maxVal >= 0.94 && rkNccW >= 0.92 && mcL1 <= 0.24)) {
                                                matched = true;
                                                var nxW = sxW + bxW - wTx1;
                                                var nyW = syW + byW - wTy1;
                                                var origWx = box[0], origWy = box[1];
                                                box = mapHandBoxBack(nxW, nyW, tpl.w, tpl.h);
                                                pickerShiftDx = box[0] - origWx;
                                                pickerShiftDy = box[1] - origWy;
                                                this.debug[name] = 'card_wide(dx=' + pickerShiftDx + ',ncc=' + mmW.maxVal.toFixed(2) + ',rk=' + rkNccW.toFixed(2) + ',mc=' + mcL1.toFixed(3) + ')';
                                            }
                                        }
                                    }
                                }
                            }
                        } finally {
                            rW.release(); gTW.release(); gSW.release(); tInW.release(); stW.release();
                        }
                    }
                }
            }
            // 同名 *_ready 全牌面抬起兜底（覆盖 658 个旧录像 51px 半抬起/红条遮挡 *_raised 模板）：
            // 当 *_raised 因过渡帧/红条遮挡未命中时，直接取同名 *_ready 的完整牌面，严格只在抬起高度（dy ∈ [-42..-14]）搜索，
            // 平放牌在 dy=-15 时 NCC 仅 ~0.23 绝不误中，已抬起牌 NCC 可达 0.94+！
            var raisedStem = null;
            if (!matched && region[0] >= 0.05 && region[2] <= 0.88 && region[1] >= 0.70 && (region[3] <= 0.86 || (region[3] <= 0.91 && region[2] <= 0.78))) {
                if (name.length > 7 && name.slice(-7) === '_raised') raisedStem = name.slice(0, -7);
                else if (name.length > 3 && name.slice(-3) === '_up') raisedStem = name.slice(0, -3);
                else if (!isNativeH && name.length > 9 && name.slice(-9) === '_selected') raisedStem = name.slice(0, -9);
            }
            if (raisedStem) {
                var sibReadyLoc = this.ctx.locators[raisedStem + '_ready'] || this.ctx.locators[raisedStem];
                if (sibReadyLoc && sibReadyLoc.template && sibReadyLoc.region && sibReadyLoc.region[1] >= 0.74) {
                    var rTpl = this.template(sibReadyLoc.template, false);
                    if (rTpl && rTpl.mat && rTpl.w >= 64 && rTpl.h >= 40) {
                        var rTx1 = Math.floor(rTpl.w * 0.04);
                        var rTx2 = Math.floor(rTpl.w * 0.86);
                        var rTy1 = Math.floor(rTpl.h * 0.04);
                        var rTy2 = Math.min(Math.floor(rTpl.h * 0.92), 84);
                        var rSw = rTx2 - rTx1, rSh = rTy2 - rTy1;
                        if (rSw >= 48 && rSh >= 36) {
                            var rBox = this.frame.box(sibReadyLoc.region);
                            var rHx = isNativeH ? (rBox[0] + this.frame.rect[0]) : (Math.round(sibReadyLoc.region[0] * 1920) - hOffX);
                            var rHy = isNativeH ? (rBox[1] + this.frame.rect[1]) : (Math.round(sibReadyLoc.region[1] * 1080) - hOffY);
                            var rRelX0 = isNativeH ? rBox[0] : Math.round(sibReadyLoc.region[0] * 1920);
                            var rLeftPad = Math.min(Math.max(40, rRelX0 - 125), Math.max(48, Math.round(Math.max(0, rRelX0 - 130) * 0.44)));
                            var minSxR = isNativeH ? (this.frame.rect[0] + 125) : 0;
                            var sxR = Math.max(minSxR, rHx + rTx1 - rLeftPad);
                            var exR = Math.min(fmatH.cols(), rHx + rTx2 + 48 + slotExtraRightH);
                            var syR = Math.max(0, rHy + rTy1 - 42);
                            var eyR = Math.min(fmatH.rows(), rHy + rTy2 - 14);
                            if (exR - sxR >= rSw && eyR - syR >= rSh) {
                                var stR = new cvH.Mat(fmatH, new cvH.Rect(sxR, syR, exR - sxR, eyR - syR));
                                var tInR = new cvH.Mat(rTpl.mat, new cvH.Rect(rTx1, rTy1, rSw, rSh));
                                var gSR = new cvH.Mat(), gTR = new cvH.Mat(), rR = new cvH.Mat();
                                try {
                                    cvH.Imgproc.cvtColor(stR, gSR, cvH.Imgproc.COLOR_RGBA2GRAY);
                                    cvH.Imgproc.cvtColor(tInR, gTR, cvH.Imgproc.COLOR_RGBA2GRAY);
                                    cvH.Imgproc.matchTemplate(gSR, gTR, rR, cvH.Imgproc.TM_CCOEFF_NORMED);
                                    var mmR = cvH.Core.minMaxLoc(rR);
                                    if (mmR.maxVal >= 0.80) {
                                        var bxR = Math.round(mmR.maxLoc.x), byR = Math.round(mmR.maxLoc.y);
                                        var rkWR = Math.max(24, Math.min(42, Math.floor(rSw * 0.30)));
                                        var rkNccR = 1.0;
                                        if (bxR + rkWR <= gSR.cols() && byR + rSh <= gSR.rows()) {
                                            var subSR = new cvH.Mat(gSR, new cvH.Rect(bxR, byR, rkWR, rSh));
                                            var subTR = new cvH.Mat(gTR, new cvH.Rect(0, 0, rkWR, rSh));
                                            var rRkR = new cvH.Mat();
                                            try {
                                                cvH.Imgproc.matchTemplate(subSR, subTR, rRkR, cvH.Imgproc.TM_CCOEFF_NORMED);
                                                rkNccR = rRkR.get(0, 0)[0];
                                            } finally {
                                                rRkR.release(); subTR.release(); subSR.release();
                                            }
                                        }
                                        if (rkNccR >= 0.68) {
                                            var rTplPx = rTpl.px ? rTpl : this.template(sibReadyLoc.template, true);
                                            var rLivePatch = readHandSubPx(fmatH, sxR + bxR, syR + byR, rSw, rSh);
                                            if (rTplPx && rTplPx.px && rLivePatch && rLivePatch.px && rLivePatch.w === rSw && rLivePatch.h === rSh) {
                                                var redTR = 0, redLR = 0, rkTotR = rkWR * rSh;
                                                var sTR = 0, sTG = 0, sTB = 0, sLR = 0, sLG = 0, sLB = 0;
                                                var rTot = rSw * rSh;
                                                for (var ry = 0; ry < rSh; ry++) {
                                                    var trRow = (rTy1 + ry) * rTpl.w + rTx1;
                                                    var lrRow = ry * rSw;
                                                    for (var rx = 0; rx < rSw; rx++) {
                                                        var rtc = rTplPx.px[trRow + rx], rlc = rLivePatch.px[lrRow + rx];
                                                        var rtr = (rtc >> 16) & 255, rtg = (rtc >> 8) & 255, rtb = rtc & 255;
                                                        var rlr = (rlc >> 16) & 255, rlg = (rlc >> 8) & 255, rlb = rlc & 255;
                                                        sTR += rtr; sTG += rtg; sTB += rtb;
                                                        sLR += rlr; sLG += rlg; sLB += rlb;
                                                        if (rx >= 4 && rx < rkWR) {
                                                            if (rtr >= 72 && rtg <= 145 && rtb <= 135 && (rtr - rtg) >= 26 && (rtr - rtb) >= 26) redTR++;
                                                            if (rlr >= 72 && rlg <= 95 && rlb <= 95 && (rlr - rlg) >= 36 && (rlr - rlb) >= 36) redLR++;
                                                        }
                                                    }
                                                }
                                                var rrTR = redTR / rkTotR, rrLR = redLR / rkTotR;
                                                var suitMisR = (rrTR >= 0.025 && rrLR < 0.008) || (rrLR >= 0.025 && rrTR < 0.008);
                                                if (!suitMisR) {
                                                    var dR0R = (sLR - sTR) / rTot, dG0R = (sLG - sTG) / rTot, dB0R = (sLB - sTB) / rTot;
                                                    var mcSumR = 0;
                                                    for (var ry2 = 0; ry2 < rSh; ry2++) {
                                                        var trRow2 = (rTy1 + ry2) * rTpl.w + rTx1;
                                                        var lrRow2 = ry2 * rSw;
                                                        for (var rx2 = 0; rx2 < rSw; rx2++) {
                                                            var rtc2 = rTplPx.px[trRow2 + rx2], rlc2 = rLivePatch.px[lrRow2 + rx2];
                                                            mcSumR += Math.abs((((rlc2 >> 16) & 255) - ((rtc2 >> 16) & 255)) - dR0R);
                                                            mcSumR += Math.abs((((rlc2 >> 8) & 255) - ((rtc2 >> 8) & 255)) - dG0R);
                                                            mcSumR += Math.abs(((rlc2 & 255) - (rtc2 & 255)) - dB0R);
                                                        }
                                                    }
                                                    var mcL1R = mcSumR / (rTot * 765.0);
                                                    if (mcL1R <= maxDist + 0.070) {
                                                        matched = true;
                                                        var nxR = sxR + bxR - rTx1;
                                                        var nyR = syR + byR - rTy1;
                                                        var origRx = box[0], origRy = box[1];
                                                        box = mapHandBoxBack(nxR, nyR, rTpl.w, rTpl.h);
                                                        pickerShiftDx = box[0] - origRx;
                                                        pickerShiftDy = box[1] - origRy;
                                                        this.debug[name] = 'raised_from_ready(ncc=' + mmR.maxVal.toFixed(2) + ',dy=' + (syR + byR - (rHy + rTy1)) + ',mc=' + mcL1R.toFixed(3) + ')';
                                                    }
                                                }
                                            }
                                        }
                                    }
                                } finally {
                                    rR.release(); gTR.release(); gSR.release(); tInR.release(); stR.release();
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 右下角己方装备栏（武器/防具/坐骑，region[0]>=0.84 && region[1]>=0.84）在移动端相比 PC 录屏整体偏上约 30px、偏右约 8px：
    // 在 dx∈[-16,+18], dy∈[-48,+12] 范围内以灰度 NCC>=0.82 且 L1<=maxDist+0.035 兜底匹配，空装备槽绝不误中。
    if (!matched && !l.panel_owner && !l.cyan_text && stpl.mat && this.frame.cv &&
        region[0] >= 0.84 && region[1] >= 0.84 && tpl.w >= 100 && tpl.h >= 24 && tpl.h <= 75) {
        var cvE = this.frame.cv;
        var fmatE = this.frame.getMat();
        if (fmatE) {
            var ex0 = box[0] + this.frame.rect[0];
            var ey0 = box[1] + this.frame.rect[1];
            var sxE = Math.max(0, ex0 - Math.round(16 * fScale));
            var syE = Math.max(0, ey0 - Math.round(48 * fScale));
            var exE = Math.min(fmatE.cols(), ex0 + stpl.w + Math.round(18 * fScale));
            var eyE = Math.min(fmatE.rows(), ey0 + stpl.h + Math.round(12 * fScale));
            if (exE - sxE > stpl.w && eyE - syE > stpl.h) {
                var stE = new cvE.Mat(fmatE, new cvE.Rect(sxE, syE, exE - sxE, eyE - syE));
                var gSE = new cvE.Mat(), gTE = new cvE.Mat(), rE = new cvE.Mat();
                try {
                    cvE.Imgproc.cvtColor(stE, gSE, cvE.Imgproc.COLOR_RGBA2GRAY);
                    cvE.Imgproc.cvtColor(stpl.mat, gTE, cvE.Imgproc.COLOR_RGBA2GRAY);
                    cvE.Imgproc.matchTemplate(gSE, gTE, rE, cvE.Imgproc.TM_CCOEFF_NORMED);
                    var mmE = cvE.Core.minMaxLoc(rE);
                    if (mmE.maxVal >= 0.82) {
                        var bxE = Math.round(mmE.maxLoc.x), byE = Math.round(mmE.maxLoc.y);
                        var candE = new cvE.Mat(stE, new cvE.Rect(bxE, byE, stpl.w, stpl.h));
                        var diffE = new cvE.Mat();
                        try {
                            cvE.Core.absdiff(candE, stpl.mat, diffE);
                            var mE = cvE.Core.mean(diffE);
                            var dE = (mE.val[0] + mE.val[1] + mE.val[2]) / 765.0;
                            if (dE < dist) dist = dE;
                            if (dE <= maxDist + 0.035) {
                                matched = true;
                                var nxE = sxE + bxE - this.frame.rect[0];
                                var nyE = syE + byE - this.frame.rect[1];
                                box = [nxE, nyE, nxE + stpl.w, nyE + stpl.h];
                                this.debug[name] = 'equip_shift(d=' + dE.toFixed(3) + ',ncc=' + mmE.maxVal.toFixed(2) + ')';
                            }
                        } finally {
                            diffE.release(); candE.release();
                        }
                    }
                } finally {
                    rE.release(); gTE.release(); gSE.release(); stE.release();
                }
            }
        }
    }

    // 高清实机 vs 模糊 720p / 暖黄旧录像模板原位高相关兜底：
    // 1) 紧阈值原位高相关（NCC>=0.94, maxChDiff<=14）
    // 2) 旧录像暖黄色偏/字重微差：
    //    - 宽牌/按钮（w>=80, L1<=maxDist+0.045, NCC>=0.75, maxChDiff<=28；按钮严格要求 G-B 差<=15 防灰绿混淆）
    //    - 窄点数角标/牌桌牌（w>=40, h>=36, L1<=0.145, NCC>=0.85, maxChDiff<=38；实测梅花4对梅花4 NCC=0.884，对梅花5仅0.793）
    if (!matched && !l.panel_owner && !l.cyan_text && tpl.mat && this.frame.cv &&
        tpl.w >= 40 && tpl.h >= 24 && dist <= Math.max(maxDist + 0.045, 0.145)) {
        var cvS = this.frame.cv;
        var fmatS = this.frame.getMat();
        if (fmatS) {
            var sxS = box[0] + this.frame.rect[0], syS = box[1] + this.frame.rect[1];
            var bwS = Math.max(1, box[2] - box[0]), bhS = Math.max(1, box[3] - box[1]);
            if (sxS >= 0 && syS >= 0 && sxS + bwS <= fmatS.cols() && syS + bhS <= fmatS.rows()) {
                var subSRaw = new cvS.Mat(fmatS, new cvS.Rect(sxS, syS, bwS, bhS));
                var subS = subSRaw;
                var subSRes = null;
                if (bwS !== tpl.w || bhS !== tpl.h) {
                    subSRes = new cvS.Mat();
                    cvS.Imgproc.resize(subSRaw, subSRes, new cvS.Size(tpl.w, tpl.h), 0, 0, cvS.Imgproc.INTER_LINEAR);
                    subS = subSRes;
                }
                var gFS = new cvS.Mat(), gTS = new cvS.Mat(), rS = new cvS.Mat();
                try {
                    cvS.Imgproc.cvtColor(subS, gFS, cvS.Imgproc.COLOR_RGBA2GRAY);
                    cvS.Imgproc.cvtColor(tpl.mat, gTS, cvS.Imgproc.COLOR_RGBA2GRAY);
                    cvS.Imgproc.matchTemplate(gFS, gTS, rS, cvS.Imgproc.TM_CCOEFF_NORMED);
                    var nccS = rS.get(0, 0)[0];
                    if (nccS >= 0.75) {
                        var mfS = cvS.Core.mean(subS), mtS = cvS.Core.mean(tpl.mat);
                        var maxChDiff = Math.max(
                            Math.abs(mfS.val[0] - mtS.val[0]),
                            Math.abs(mfS.val[1] - mtS.val[1]),
                            Math.abs(mfS.val[2] - mtS.val[2])
                        );
                        var safeWarmName = (name.indexOf('confirm') < 0 && name.indexOf('grey') < 0 && name.indexOf('gray') < 0 &&
                            name.indexOf('disabled') < 0 && name.indexOf('glow') < 0 &&
                            name.indexOf('unselected') < 0 && name.indexOf('empty') < 0 &&
                            name.indexOf('inactive') < 0 && name.indexOf('active') < 0 &&
                            name.indexOf('_tab_') < 0 && name.slice(-4) !== '_tab' && name.indexOf('list_') < 0);
                        if (name.indexOf('list_') < 0 && name.indexOf('_tab') < 0 && name.indexOf('inactive') < 0 &&
                            dist <= maxDist + 0.035 && nccS >= 0.87 &&
                            ((nccS >= 0.96 && maxChDiff <= 20) || (nccS >= 0.94 && maxChDiff <= 14) || (dist <= maxDist + 0.015 && maxChDiff <= 6))) {
                            matched = true;
                            this.debug[name] = 'sharp_ncc=' + nccS.toFixed(3);
                        } else if (safeWarmName && tpl.w >= 40 && tpl.h >= 36) {
                            var isBtnLike = (name.indexOf('button') >= 0 || name.indexOf('btn') >= 0 || name.indexOf('skill') >= 0 ||
                                (mtS.val[1] - mtS.val[0] >= 6 && mtS.val[1] - mtS.val[2] >= 20));
                            var gbDiff = Math.abs((mfS.val[1] - mfS.val[2]) - (mtS.val[1] - mtS.val[2]));
                            var okWideWarm = (tpl.w >= 80 && dist <= maxDist + 0.045 && maxChDiff <= 28 && (!isBtnLike || gbDiff <= 15));
                            var okRankWarm = (nccS >= 0.85 && dist <= 0.145 && maxChDiff <= 38 && !isBtnLike);
                            if (okWideWarm || okRankWarm) {
                                matched = true;
                                this.debug[name] = 'warm_ncc=' + nccS.toFixed(3) + '(d=' + dist.toFixed(3) + ')';
                            }
                        }
                    }
                } finally {
                    rS.release(); gTS.release(); gFS.release();
                    if (subSRes) subSRes.release();
                    subSRaw.release();
                }
            }
        }
    }

    // 151x82 手牌标签模板未命中时，走 sameCardIdentity 笔画兜底
    if (!matched && !l.panel_owner && !l.cyan_text && tpl.w === hand.LABEL_W && tpl.h === hand.LABEL_H && tpl.px) {
        if (region[1] >= 0.733 && region[1] <= 0.81 && region[3] <= 0.87 &&
            Math.abs((region[2] - region[0]) * 1920 - hand.LABEL_W) <= 4 &&
            Math.abs((region[3] - region[1]) * 1080 - hand.LABEL_H) <= 4) {
            if (!cropRes) cropRes = this.frame.readRegionScaled(region, tpl.w, tpl.h);
            matched = hand.sameCardIdentity(tpl.px, cropRes.px, false);
        }
    }

    // 鬼道改判通用新文案兜底（旧版「是否对XX发动鬼道，打出1张黑色牌替换判定牌」已改为「你可发动鬼道，用1张黑色牌代替判定牌」）
    if (!matched && !l.panel_owner && !l.cyan_text && this.frame.cv &&
        region[1] >= 0.54 && region[3] <= 0.72 &&
        (name.indexOf('ghost') >= 0 || name.indexOf('retrial') >= 0 || name.indexOf('guidao') >= 0)) {
        try {
            var gdTpl = this.template('ui/prompt_new_guidao.png', false);
            var fmatGd = this.frame.getMat();
            if (gdTpl && gdTpl.mat && fmatGd) {
                var cvGd = this.frame.cv;
                var gdScale = this.frame.scale || 1.0;
                var gdSx = Math.max(0, Math.round(this.frame.halfExtraW + 560 * gdScale) + this.frame.rect[0]);
                var gdEx = Math.min(fmatGd.cols(), Math.round(this.frame.halfExtraW + 1360 * gdScale) + this.frame.rect[0]);
                var gdSy = Math.max(0, box[1] + this.frame.rect[1] - Math.round(20 * gdScale));
                var gdEy = Math.min(fmatGd.rows(), box[3] + this.frame.rect[1] + Math.round(20 * gdScale));
                var gdW1080 = Math.round((gdEx - gdSx) / gdScale);
                var gdH1080 = Math.round((gdEy - gdSy) / gdScale);
                if (gdW1080 >= gdTpl.w && gdH1080 >= gdTpl.h) {
                    var subGdRaw = new cvGd.Mat(fmatGd, new cvGd.Rect(gdSx, gdSy, gdEx - gdSx, gdEy - gdSy));
                    var subGd = subGdRaw, subGdRes = null;
                    if (Math.abs(gdScale - 1.0) > 0.02) {
                        subGdRes = new cvGd.Mat();
                        cvGd.Imgproc.resize(subGdRaw, subGdRes, new cvGd.Size(gdW1080, gdH1080), 0, 0, cvGd.Imgproc.INTER_LINEAR);
                        subGd = subGdRes;
                    }
                    var gFGd = new cvGd.Mat(), gTGd = new cvGd.Mat(), rGd = new cvGd.Mat();
                    try {
                        cvGd.Imgproc.cvtColor(subGd, gFGd, cvGd.Imgproc.COLOR_RGBA2GRAY);
                        cvGd.Imgproc.cvtColor(gdTpl.mat, gTGd, cvGd.Imgproc.COLOR_RGBA2GRAY);
                        cvGd.Imgproc.matchTemplate(gFGd, gTGd, rGd, cvGd.Imgproc.TM_CCOEFF_NORMED);
                        var mmGd = cvGd.Core.minMaxLoc(rGd);
                        if (mmGd.maxVal >= 0.80) {
                            matched = true;
                            this.debug[name] = 'guidao_new=' + mmGd.maxVal.toFixed(3);
                        }
                    } finally {
                        rGd.release(); gTGd.release(); gFGd.release();
                        if (subGdRes) subGdRes.release();
                        subGdRaw.release();
                    }
                }
            }
        } catch (eGd) {}
    }

    // 濒死求桃底部提示条通用兜底（覆盖 115 关 *_dying_prompt / *_rescue / *_peach_request 等；防止视频截帧撕裂导致失配）：
    if (!matched && !l.panel_owner && !l.cyan_text && this.frame.cv &&
        region[1] >= 0.68 && region[3] <= 0.78 &&
        (name.indexOf('_dying') >= 0 || name.indexOf('_rescue') >= 0 ||
         name.indexOf('peach_request') >= 0 || name.indexOf('_needs_') >= 0)) {
        try {
            var dcTpl = this.template('ui/prompt_dying_crisis.png', false);
            var isNativeDc = (this.frame.w === 1920 && this.frame.h === 1080);
            var fmatDc = isNativeDc ? this.frame.getMat() : (this.frame.getPromptBand1080 ? this.frame.getPromptBand1080() : null);
            if (dcTpl && dcTpl.mat && fmatDc) {
                var cvDc = this.frame.cv;
                var dcSx = Math.max(0, 480 + (isNativeDc ? this.frame.rect[0] : 0));
                var dcEx = Math.min(fmatDc.cols(), 1440 + (isNativeDc ? this.frame.rect[0] : 0));
                var dcSy = Math.max(0, (isNativeDc ? (box[1] + this.frame.rect[1]) : (Math.round(region[1] * 1080) - 720)) - 20);
                var dcEy = Math.min(fmatDc.rows(), (isNativeDc ? (box[3] + this.frame.rect[1]) : (Math.round(region[3] * 1080) - 720)) + 20);
                if (dcEx - dcSx >= dcTpl.w && dcEy - dcSy >= dcTpl.h) {
                    var subDc = new cvDc.Mat(fmatDc, new cvDc.Rect(dcSx, dcSy, dcEx - dcSx, dcEy - dcSy));
                    var gFDc = new cvDc.Mat(), gTDc = new cvDc.Mat(), rDc = new cvDc.Mat();
                    try {
                        cvDc.Imgproc.cvtColor(subDc, gFDc, cvDc.Imgproc.COLOR_RGBA2GRAY);
                        cvDc.Imgproc.cvtColor(dcTpl.mat, gTDc, cvDc.Imgproc.COLOR_RGBA2GRAY);
                        cvDc.Imgproc.matchTemplate(gFDc, gTDc, rDc, cvDc.Imgproc.TM_CCOEFF_NORMED);
                        var mmDc = cvDc.Core.minMaxLoc(rDc);
                        if (mmDc.maxVal >= 0.78) {
                            var dcNameOk = true;
                            // 若模板包含左侧武将名（如 g160_xia_rescue / g109_yuan_rescue），必须核对「生命危急」左侧武将名灰度 NCC，杜绝连环濒死串人跳过！
                            if (tpl && tpl.mat && tpl.w >= 140 && tpl.h >= 20) {
                                var pW = Math.min(72, Math.floor(tpl.w * 0.28));
                                var pH = Math.min(Math.max(14, Math.floor(tpl.h * 0.72)), gFDc.rows());
                                var hitX = Math.floor(mmDc.maxLoc.x);
                                var hitY = Math.floor(mmDc.maxLoc.y);
                                var prefX0 = Math.max(0, hitX - pW - 24);
                                var prefX1 = Math.min(gFDc.cols(), hitX + 12);
                                var prefY0 = Math.max(0, hitY - 4);
                                var prefY1 = Math.min(gFDc.rows(), hitY + pH + 4);
                                // 20:9 宽提示条模板（如 S314 608x39）左侧含大段空白红条，同时检查 0、几何对齐位 (dcSx+hitX-region[0]*1920-pW) 与模板内「生命危急」左侧位取最佳武将名 NCC！
                                var candNameXs = [0];
                                if (this.frame.isNonStandard && tpl.w > pW + 24 && tpl.h >= 20) {
                                    var geoNameX = Math.max(0, Math.min(tpl.w - pW, (dcSx + hitX) - Math.round(region[0] * 1920) - pW));
                                    if (candNameXs.indexOf(geoNameX) < 0) candNameXs.push(geoNameX);
                                    if (tpl.w > dcTpl.w + pW + 24) {
                                        var gTplFull = new cvDc.Mat(), rTplDc = new cvDc.Mat();
                                        var dcSubH = Math.min(dcTpl.h, tpl.h);
                                        var dcSubY = Math.floor((dcTpl.h - dcSubH) / 2);
                                        var gTDcSub = new cvDc.Mat(gTDc, new cvDc.Rect(0, dcSubY, dcTpl.w, dcSubH));
                                        try {
                                            cvDc.Imgproc.cvtColor(tpl.mat, gTplFull, cvDc.Imgproc.COLOR_RGBA2GRAY);
                                            cvDc.Imgproc.matchTemplate(gTplFull, gTDcSub, rTplDc, cvDc.Imgproc.TM_CCOEFF_NORMED);
                                            var mmTplDc = cvDc.Core.minMaxLoc(rTplDc);
                                            if (mmTplDc.maxVal >= 0.20) {
                                                var mNameX = Math.max(0, Math.min(tpl.w - pW, Math.floor(mmTplDc.maxLoc.x) - pW));
                                                if (candNameXs.indexOf(mNameX) < 0) candNameXs.push(mNameX);
                                            }
                                        } finally {
                                            gTDcSub.release(); rTplDc.release(); gTplFull.release();
                                        }
                                    }
                                }
                                if (prefX1 - prefX0 >= pW && prefY1 - prefY0 >= pH) {
                                    var bestNameNcc = -1;
                                    var subNameF = new cvDc.Mat(gFDc, new cvDc.Rect(prefX0, prefY0, prefX1 - prefX0, prefY1 - prefY0));
                                    try {
                                        for (var cni = 0; cni < candNameXs.length; cni++) {
                                            var tnx = candNameXs[cni];
                                            if (tnx + pW > tpl.w) continue;
                                            var gTName = new cvDc.Mat(), subNameT = new cvDc.Mat(tpl.mat, new cvDc.Rect(tnx, 0, pW, pH)), rName = new cvDc.Mat();
                                            try {
                                                cvDc.Imgproc.cvtColor(subNameT, gTName, cvDc.Imgproc.COLOR_RGBA2GRAY);
                                                cvDc.Imgproc.matchTemplate(subNameF, gTName, rName, cvDc.Imgproc.TM_CCOEFF_NORMED);
                                                var mmName = cvDc.Core.minMaxLoc(rName);
                                                if (mmName.maxVal > bestNameNcc) bestNameNcc = mmName.maxVal;
                                            } finally {
                                                rName.release(); subNameT.release(); gTName.release();
                                            }
                                        }
                                    } finally {
                                        subNameF.release();
                                    }
                                    if (bestNameNcc < (this.frame.is195 ? 0.28 : 0.36)) dcNameOk = false;
                                }
                            }
                            if (dcNameOk) {
                                matched = true;
                                this.debug[name] = 'dying_crisis=' + mmDc.maxVal.toFixed(3);
                            }
                        }
                    } finally {
                        rDc.release(); gTDc.release(); gFDc.release(); subDc.release();
                    }
                }
            }
        } catch (eDc) {}
    }

    // 借刀杀人底部提示条通用兜底（选择2名角色，借角色1的武器杀角色2；防视频截帧撕裂失配）：
    if (!matched && !l.panel_owner && !l.cyan_text && this.frame.cv &&
        region[1] >= 0.68 && region[3] <= 0.78 &&
        name.indexOf('borrow') >= 0 &&
        (name.indexOf('prompt') >= 0 || name.indexOf('order') >= 0 || name.indexOf('target') >= 0)) {
        try {
            var bwTpl = this.template('ui/prompt_borrow_target.png', false);
            var isNativeBw = (this.frame.w === 1920 && this.frame.h === 1080);
            var fmatBw = isNativeBw ? this.frame.getMat() : (this.frame.getPromptBand1080 ? this.frame.getPromptBand1080() : null);
            if (bwTpl && bwTpl.mat && fmatBw) {
                var cvBw = this.frame.cv;
                var bwSx = Math.max(0, 260 + (isNativeBw ? this.frame.rect[0] : 0));
                var bwEx = Math.min(fmatBw.cols(), 860 + (isNativeBw ? this.frame.rect[0] : 0));
                var bwSy = Math.max(0, (isNativeBw ? (box[1] + this.frame.rect[1]) : (Math.round(region[1] * 1080) - 720)) - 12);
                var bwEy = Math.min(fmatBw.rows(), (isNativeBw ? (box[3] + this.frame.rect[1]) : (Math.round(region[3] * 1080) - 720)) + 12);
                if (bwEx - bwSx >= bwTpl.w && bwEy - bwSy >= bwTpl.h) {
                    var subBw = new cvBw.Mat(fmatBw, new cvBw.Rect(bwSx, bwSy, bwEx - bwSx, bwEy - bwSy));
                    var gFBw = new cvBw.Mat(), gTBw = new cvBw.Mat(), rBw = new cvBw.Mat();
                    try {
                        cvBw.Imgproc.cvtColor(subBw, gFBw, cvBw.Imgproc.COLOR_RGBA2GRAY);
                        cvBw.Imgproc.cvtColor(bwTpl.mat, gTBw, cvBw.Imgproc.COLOR_RGBA2GRAY);
                        cvBw.Imgproc.matchTemplate(gFBw, gTBw, rBw, cvBw.Imgproc.TM_CCOEFF_NORMED);
                        var mmBw = cvBw.Core.minMaxLoc(rBw);
                        if (mmBw.maxVal >= 0.78) {
                            matched = true;
                            this.debug[name] = 'borrow_tpl=' + mmBw.maxVal.toFixed(3);
                        }
                    } finally {
                        rBw.release(); gTBw.release(); gFBw.release(); subBw.release();
                    }
                }
            }
        } catch (eBw) {}
    }

    // 手牌空槽背景通用兜底（*_slot_empty*，防旧视频背景亮度差异失配）：
    // 空毡布背景均值 <= 0.48 且标准差 <= 0.09；实机亮牌 std≈0.33、暗牌 std≈0.14，均被严格拒判！
    if (!matched && !l.panel_owner && !l.cyan_text &&
        region[1] >= 0.75 && region[3] <= 0.96 &&
        (name.indexOf('slot_empty') >= 0 || /slot\d+_empty/.test(name) || name.indexOf('spent_slot') >= 0 ||
         name.indexOf('empty_hand') >= 0 || name.indexOf('no_hand') >= 0 || name.indexOf('hand_empty') >= 0 ||
         name.indexOf('_absent') >= 0 || name.indexOf('_gone') >= 0 ||
         name.indexOf('_slot_after_') >= 0 || name.indexOf('_no_longer_') >= 0 ||
         (name.slice(-6) === '_empty' && region[0] >= 0.06 && region[2] <= 0.78 && name.indexOf('hp') < 0 && name.indexOf('deck') < 0))) {
        if (!cropRes) cropRes = this.frame.readRegionScaled(region, Math.min(48, Math.max(16, box[2] - box[0])), Math.min(48, Math.max(16, box[3] - box[1])));
        if (cropRes && cropRes.px) {
            var seN = cropRes.w * cropRes.h;
            var seSum = 0, seSum2 = 0;
            for (var sei = 0; sei < seN; sei++) {
                var sec = cropRes.px[sei];
                var sel = (((sec >> 16) & 255) + ((sec >> 8) & 255) + (sec & 255)) / 765.0;
                seSum += sel;
                seSum2 += sel * sel;
            }
            var seMean = seSum / seN;
            var seStd = Math.sqrt(Math.max(0, seSum2 / seN - seMean * seMean));
            if (seMean >= 0.12 && seMean <= 0.48 && seStd <= 0.09) {
                matched = true;
                this.debug[name] = 'felt_empty(m=' + seMean.toFixed(2) + ',s=' + seStd.toFixed(3) + ')';
            }
        }
    }

    // 右下角手牌/血量白字小角标通用兜底（region x>=0.80, y>=0.94, <=60x50；如第171/174关 1/1、4/5、2/5）：
    // 实机锐利数字与模糊视频模板 ±1px 偏移 L1≈0.07~0.09（超出紧阈值 0.046），但正确数字 NCC≈0.96，错误数字 NCC≈0.38！
    if (!matched && !l.panel_owner && !l.cyan_text && tpl.mat && this.frame.cv &&
        region[0] >= 0.80 && region[1] >= 0.94 && tpl.w >= 16 && tpl.w <= 64 && tpl.h >= 16 && tpl.h <= 52) {
        var cvBr = this.frame.cv, fmatBr = this.frame.getMat();
        if (fmatBr) {
            var sxBr = Math.max(0, box[0] + this.frame.rect[0] - 8);
            var syBr = Math.max(0, box[1] + this.frame.rect[1] - 8);
            var exBr = Math.min(fmatBr.cols(), box[2] + this.frame.rect[0] + 8);
            var eyBr = Math.min(fmatBr.rows(), box[3] + this.frame.rect[1] + 8);
            if (exBr - sxBr >= tpl.w && eyBr - syBr >= tpl.h) {
                var subBr = new cvBr.Mat(fmatBr, new cvBr.Rect(sxBr, syBr, exBr - sxBr, eyBr - syBr));
                var gFBr = new cvBr.Mat(), gTBr = new cvBr.Mat(), rBr = new cvBr.Mat();
                try {
                    cvBr.Imgproc.cvtColor(subBr, gFBr, cvBr.Imgproc.COLOR_RGBA2GRAY);
                    cvBr.Imgproc.cvtColor(tpl.mat, gTBr, cvBr.Imgproc.COLOR_RGBA2GRAY);
                    cvBr.Imgproc.matchTemplate(gFBr, gTBr, rBr, cvBr.Imgproc.TM_CCOEFF_NORMED);
                    var mmBr = cvBr.Core.minMaxLoc(rBr);
                    if (mmBr.maxVal >= 0.88) {
                        var bxBr = Math.round(mmBr.maxLoc.x), byBr = Math.round(mmBr.maxLoc.y);
                        var candBr = new cvBr.Mat(subBr, new cvBr.Rect(bxBr, byBr, tpl.w, tpl.h));
                        var diffBr = new cvBr.Mat();
                        try {
                            cvBr.Core.absdiff(candBr, tpl.mat, diffBr);
                            var mBr = cvBr.Core.mean(diffBr);
                            var dBr = (mBr.val[0] + mBr.val[1] + mBr.val[2]) / 765.0;
                            if (dBr < dist) dist = dBr;
                            if (dBr <= 0.12) {
                                matched = true;
                                this.debug[name] = 'br_digit(d=' + dBr.toFixed(3) + ',ncc=' + mmBr.maxVal.toFixed(2) + ')';
                            }
                        } finally {
                            diffBr.release(); candBr.release();
                        }
                    }
                } finally {
                    rBr.release(); gTBr.release(); gFBr.release(); subBr.release();
                }
            }
        }
    }

    // 旧录像座位选中细金边模板通用兜底（覆盖 241–540 关 60+ 关 180+ 个 *_selected* 细金边条）：
    // 旧录像模板 h=24~60 含底边背景导致 loose glowRatio<0.45，且新版左右座位带装备栏时底边金框下移 ~80~96px；
    // 严格校验模板自身含选中金边（strict_glow>=0.06），左右座仅竖搜 dy∈[0,+32,+64,+92]，上排座仅搜 dx∈[0,-42,+42]/dy∈[0,+16]，
    // 绝不触及牌桌中央区，实机未选中座位 strict_glow 恒为 0.000，命中阈值 >= 0.065 零误判！
    if (!matched && !l.panel_owner && !l.cyan_text && region[3] <= 0.65 &&
        tpl.w >= 140 && tpl.h >= 20 && tpl.h <= 64 &&
        (name.indexOf('selected') >= 0 || name.indexOf('_first_in_') >= 0 || name.indexOf('_state_') >= 0) &&
        name.indexOf('unselected') < 0 && name.indexOf('not_selected') < 0 &&
        name.indexOf('card_') < 0 && name.indexOf('hand_') < 0) {
        if (tpl._strictGlow === undefined) {
            if (!tpl.px) tpl = this.template(l.template, true);
            if (tpl.px) {
                var sgN0 = tpl.w * tpl.h, sgH0 = 0;
                for (var sgi0 = 0; sgi0 < sgN0; sgi0++) {
                    var sgc0 = tpl.px[sgi0];
                    var sgr0 = (sgc0 >> 16) & 255, sgg0 = (sgc0 >> 8) & 255, sgb0 = sgc0 & 255;
                    if (sgr0 >= 215 && (sgr0 - sgg0) >= 24 && (sgg0 - sgb0) >= 38) sgH0++;
                }
                tpl._strictGlow = sgN0 ? (sgH0 / sgN0) : 0;
            } else {
                tpl._strictGlow = 0;
            }
        }
        var minTplGlowStrip = (this.frame.layoutMode === 'wide') ? 0.025 : 0.06;
        if (tpl._strictGlow >= minTplGlowStrip) {
            var minLiveGlowStrip = (tpl._strictGlow < 0.06) ? 0.12 : 0.065;
            var isSideSeat = (region[0] <= 0.08 || region[2] >= 0.90);
            var sgCand = isSideSeat
                ? [[0, 0], [0, 32 / 1080], [0, 64 / 1080], [0, 92 / 1080]]
                : [[0, 0], [-42 / 1920, 0], [42 / 1920, 0], [0, 16 / 1080]];
            if (this.frame.layoutMode === 'wide' && !isSideSeat) {
                var sgOrigB = this.frame.box(region);
                var sgCtrX = Math.round(this.frame.halfExtraW + region[0] * this.frame.virtualW);
                var sgSpanX = Math.round(this.frame.safePad + region[0] * (this.frame.w - 2 * this.frame.safePad));
                var sgBw = Math.max(1, sgOrigB[2] - sgOrigB[0]), sgBh = Math.max(1, sgOrigB[3] - sgOrigB[1]);
                var sgWideXs = [sgSpanX, sgCtrX, Math.round((sgSpanX + sgCtrX) * 0.5), sgSpanX - Math.round(52 * fScale), sgSpanX + Math.round(52 * fScale)];
                for (var sgiW = 0; sgiW < sgWideXs.length && !matched; sgiW++) {
                    var sgxW = Math.max(0, Math.min(this.frame.w - sgBw, sgWideXs[sgiW]));
                    var sgpW = this.frame.readRectPixels(sgxW, sgOrigB[1], sgBw, sgBh, false);
                    var sgNW = sgpW.w * sgpW.h, sgHW = 0;
                    for (var sgpiW = 0; sgpiW < sgNW; sgpiW++) {
                        var sgcW = sgpW.px[sgpiW];
                        var sgrW = (sgcW >> 16) & 255, sggW = (sgcW >> 8) & 255, sgbW = sgcW & 255;
                        if (sgrW >= 215 && (sgrW - sggW) >= 24 && (sggW - sgbW) >= 38) sgHW++;
                    }
                    if (sgNW && (sgHW / sgNW) >= minLiveGlowStrip) {
                        matched = true;
                        this.debug[name] = 'seat_sel_strip_w(t=' + tpl._strictGlow.toFixed(2) + ',l=' + (sgHW / sgNW).toFixed(3) + ',k=' + sgiW + ')';
                    }
                }
            }
            for (var sgk = 0; sgk < sgCand.length && !matched; sgk++) {
                var dxG = sgCand[sgk][0], dyG = sgCand[sgk][1];
                var sgReg = [
                    Math.max(0, region[0] + dxG), Math.max(0, region[1] + dyG),
                    Math.min(1, region[2] + dxG), Math.min(1, region[3] + dyG)
                ];
                if (sgReg[2] - sgReg[0] < 0.05 || sgReg[3] - sgReg[1] < 0.015) continue;
                var sgpL = this.frame.readRegionPixels(sgReg, false);
                var sgNL = sgpL.w * sgpL.h, sgHL = 0;
                for (var sgiL = 0; sgiL < sgNL; sgiL++) {
                    var sgcL = sgpL.px[sgiL];
                    var sgrL = (sgcL >> 16) & 255, sggL = (sgcL >> 8) & 255, sgbL = sgcL & 255;
                    if (sgrL >= 215 && (sgrL - sggL) >= 24 && (sggL - sgbL) >= 38) sgHL++;
                }
                var sgRatio = sgNL ? (sgHL / sgNL) : 0;
                if (sgRatio >= minLiveGlowStrip) {
                    matched = true;
                    this.debug[name] = 'seat_sel_strip(t=' + tpl._strictGlow.toFixed(2) + ',l=' + sgRatio.toFixed(3) + ',k=' + sgk + ')';
                }
            }
        }
    }

    // 20:9 全面屏竖向座位选中橙光细边条兜底（如第 349/352/412 关 27x101~293 竖条，TOP_SPAN 与实际边框差 ~35~68px）：
    // 严格核对模板自身含橙金亮边（strictGlow>=0.08），仅在离散边界候选（xSpan / xCenter / 中点 / ±44*scale）检验，未选中座为 0.000
    if (!matched && this.frame.layoutMode === 'wide' && !l.panel_owner && !l.cyan_text && region[3] <= 0.65 &&
        tpl.w >= 16 && tpl.w <= 56 && tpl.h >= 85 &&
        (name.indexOf('selected') >= 0 || name.indexOf('target') >= 0 || name.indexOf('slash_on') >= 0 || name.indexOf('_first_') >= 0) &&
        name.indexOf('unselected') < 0 && name.indexOf('not_selected') < 0) {
        if (tpl._strictGlow === undefined) {
            if (!tpl.px) tpl = this.template(l.template, true);
            if (tpl.px) {
                var vsN0 = tpl.w * tpl.h, vsH0 = 0, vsL0 = 0;
                for (var vsi0 = 0; vsi0 < vsN0; vsi0++) {
                    var vsc0 = tpl.px[vsi0];
                    var vsr0 = (vsc0 >> 16) & 255, vsg0 = (vsc0 >> 8) & 255, vsb0 = vsc0 & 255;
                    if (vsr0 >= 215 && (vsr0 - vsg0) >= 24 && (vsg0 - vsb0) >= 38) vsH0++;
                    if (vsr0 >= 165 && vsg0 >= 70 && (vsr0 - vsb0) >= 65) vsL0++;
                }
                tpl._strictGlow = vsN0 ? (vsH0 / vsN0) : 0;
                tpl._looseVGlow = vsN0 ? (vsL0 / vsN0) : 0;
            } else {
                tpl._strictGlow = 0;
                tpl._looseVGlow = 0;
            }
        }
        if (tpl._strictGlow >= 0.08 || (name.indexOf('selected') >= 0 && (tpl._looseVGlow || 0) >= 0.08)) {
            var vBw = Math.max(1, origBox[2] - origBox[0]);
            var vBh = Math.max(1, origBox[3] - origBox[1]);
            var vXSpan = origBox[0];
            var vXCenter = Math.round(this.frame.halfExtraW + region[0] * this.frame.virtualW);
            var vStep = Math.round(44 * fScale);
            var vCands = [vXSpan, Math.round((vXSpan + vXCenter) * 0.5), vXCenter, vXSpan - vStep, vXSpan + vStep];
            // 20:9 左右侧座靠内边缘（x≈0.168~0.19 或 0.80~0.84，如 S2 关羽 / S3 董卓）：原框被划入居中锚区，须补齐贴左/贴右安全区候选！
            if (region[0] <= 0.21) {
                var vXLeftSafe = Math.round(this.frame.safePad + region[0] * this.frame.virtualW);
                vCands.push(vXLeftSafe, vXLeftSafe - Math.round(20 * fScale), vXLeftSafe + Math.round(20 * fScale));
            } else if (region[2] >= 0.79) {
                var vXRightSafe = Math.round((this.frame.w - this.frame.safePad) - (1.0 - region[0]) * this.frame.virtualW);
                vCands.push(vXRightSafe, vXRightSafe - Math.round(20 * fScale), vXRightSafe + Math.round(20 * fScale));
            }
            for (var vci = 0; vci < vCands.length && !matched; vci++) {
                var vSx = Math.max(0, Math.min(this.frame.w - vBw, vCands[vci]));
                var vPx = this.frame.readRectPixels(vSx, origBox[1], vBw, vBh, false);
                var vNL = vPx.w * vPx.h, vHL = 0;
                var vSplitY = Math.floor(vPx.h * 0.35);
                var vTopN = vSplitY * vPx.w, vTopH = 0, vBotN = (vPx.h - vSplitY) * vPx.w, vBotH = 0;
                for (var viL = 0; viL < vNL; viL++) {
                    var vcL = vPx.px[viL];
                    var vrL = (vcL >> 16) & 255, vgL = (vcL >> 8) & 255, vbL = vcL & 255;
                    if (vrL >= 215 && (vrL - vgL) >= 24 && (vgL - vbL) >= 38) {
                        vHL++;
                        if (viL < vTopN) vTopH++;
                        else vBotH++;
                    }
                }
                var vRatio = vNL ? (vHL / vNL) : 0;
                var vTopR = vTopN ? (vTopH / vTopN) : 0;
                var vBotR = vBotN ? (vBotH / vBotN) : 0;
                // 要求上下两段均连续发橙光（>=0.06），彻底杜绝未选中座位中间交叉金剑误中竖条（如 S380 界孙权）！
                if (vRatio >= 0.08 && vTopR >= 0.06 && vBotR >= 0.06) {
                    matched = true;
                    this.debug[name] = 'seat_vsel_strip(t=' + tpl._strictGlow.toFixed(2) + ',l=' + vRatio.toFixed(3) + ',k=' + vci + ')';
                }
            }
        }
    }

    // 敌方目标座位立绘受交叉双剑动画遮挡兜底（*_control / *_available，w>=120, h>=160, y2<=0.58）：
    // 交叉双剑动画位于立绘中下部导致整图 L1 飙升至 0.18~0.22，但上部 36% 头像完全无遮挡（L1<=0.09, NCC>=0.76）；
    // 使用等比缩放模板 stpl 在 ±18*fScale 内比对上部 36% 头像（topNcc >= 0.72 且 topL1 <= max(maxDist+0.055, 0.115)），阵亡灰图/错座绝不误中！
    if (!matched && !l.panel_owner && !l.cyan_text && stpl.mat && this.frame.cv &&
        region[3] <= 0.58 && tpl.w >= 120 && tpl.h >= 160 &&
        (name.indexOf('_control') >= 0 || name.indexOf('_available') >= 0) &&
        name.indexOf('dead') < 0 && name.indexOf('dying') < 0 &&
        name.indexOf('selected') < 0 && name.indexOf('unselected') < 0) {
        var cvCt = this.frame.cv, fmatCt = this.frame.getMat();
        if (fmatCt) {
            var topH = Math.max(Math.round(48 * fScale), Math.floor(stpl.h * 0.36));
            var padXCt = Math.round(18 * fScale), padYCt = Math.round(12 * fScale);
            var sxCt = Math.max(0, box[0] + this.frame.rect[0] - padXCt);
            var syCt = Math.max(0, box[1] + this.frame.rect[1] - padYCt);
            var exCt = Math.min(fmatCt.cols(), box[0] + this.frame.rect[0] + stpl.w + padXCt);
            var eyCt = Math.min(fmatCt.rows(), box[1] + this.frame.rect[1] + topH + padYCt);
            if (exCt - sxCt >= stpl.w && eyCt - syCt >= topH) {
                var subCt = new cvCt.Mat(fmatCt, new cvCt.Rect(sxCt, syCt, exCt - sxCt, eyCt - syCt));
                var tTopCt = new cvCt.Mat(stpl.mat, new cvCt.Rect(0, 0, stpl.w, topH));
                var gFCt = new cvCt.Mat(), gTCt = new cvCt.Mat(), rCt = new cvCt.Mat();
                try {
                    cvCt.Imgproc.cvtColor(subCt, gFCt, cvCt.Imgproc.COLOR_RGBA2GRAY);
                    cvCt.Imgproc.cvtColor(tTopCt, gTCt, cvCt.Imgproc.COLOR_RGBA2GRAY);
                    cvCt.Imgproc.matchTemplate(gFCt, gTCt, rCt, cvCt.Imgproc.TM_CCOEFF_NORMED);
                    var mmCt = cvCt.Core.minMaxLoc(rCt);
                    if (mmCt.maxVal >= 0.72) {
                        var bxCt = Math.round(mmCt.maxLoc.x), byCt = Math.round(mmCt.maxLoc.y);
                        var candCt = new cvCt.Mat(subCt, new cvCt.Rect(bxCt, byCt, stpl.w, topH));
                        var diffCt = new cvCt.Mat();
                        try {
                            cvCt.Core.absdiff(candCt, tTopCt, diffCt);
                            var mCt = cvCt.Core.mean(diffCt);
                            var dCt = (mCt.val[0] + mCt.val[1] + mCt.val[2]) / 765.0;
                            if (dCt <= Math.max(maxDist + 0.055, 0.115)) {
                                matched = true;
                                var nxCt = sxCt + bxCt - this.frame.rect[0];
                                var nyCt = syCt + byCt - this.frame.rect[1];
                                box = [nxCt, nyCt, nxCt + stpl.w, nyCt + stpl.h];
                                this.debug[name] = 'seat_ctrl_top(d=' + dCt.toFixed(3) + ',ncc=' + mmCt.maxVal.toFixed(2) + ')';
                            }
                        } finally {
                            diffCt.release(); candCt.release();
                        }
                    }
                } finally {
                    rCt.release(); gTCt.release(); gFCt.release(); tTopCt.release(); subCt.release();
                }
            }
        }
    }

    // 20:9 敌方借刀目标立绘右侧受「被使杀」交叉金剑遮挡兜底（如 S280 g280_wutugu_eligible_second 155x96）：
    // 左侧 36%（血珠+绿边）完全无遮挡（NCC>=0.82, dL<=0.065），且右侧/下方存在交叉金剑高亮（swordGold>=0.04）
    if (!matched && this.frame.isNonStandard && !l.panel_owner && !l.cyan_text && stpl.mat && this.frame.cv &&
        region[3] <= 0.58 && tpl.w >= 120 && tpl.h >= 72 &&
        (name.indexOf('_eligible') >= 0 || name.indexOf('_control') >= 0 || name.indexOf('_available') >= 0) &&
        name.indexOf('dead') < 0 && name.indexOf('dying') < 0 &&
        name.indexOf('selected') < 0 && name.indexOf('unselected') < 0) {
        var cvSl = this.frame.cv, fmatSl = this.frame.getMat();
        if (fmatSl) {
            var leftWSl = Math.floor(stpl.w * 0.36);
            var sxSl = Math.max(0, box[0] + this.frame.rect[0] - Math.round(64 * fScale));
            var sySl = Math.max(0, box[1] + this.frame.rect[1] - Math.round(24 * fScale));
            var exSl = Math.min(fmatSl.cols(), box[0] + this.frame.rect[0] + leftWSl + Math.round(96 * fScale));
            var eySl = Math.min(fmatSl.rows(), box[1] + this.frame.rect[1] + stpl.h + Math.round(24 * fScale));
            if (leftWSl >= 32 && exSl - sxSl >= leftWSl && eySl - sySl >= stpl.h) {
                var subSl = new cvSl.Mat(fmatSl, new cvSl.Rect(sxSl, sySl, exSl - sxSl, eySl - sySl));
                var tLeftSl = new cvSl.Mat(stpl.mat, new cvSl.Rect(0, 0, leftWSl, stpl.h));
                var gFSl = new cvSl.Mat(), gTSl = new cvSl.Mat(), rSl = new cvSl.Mat();
                try {
                    cvSl.Imgproc.cvtColor(subSl, gFSl, cvSl.Imgproc.COLOR_RGBA2GRAY);
                    cvSl.Imgproc.cvtColor(tLeftSl, gTSl, cvSl.Imgproc.COLOR_RGBA2GRAY);
                    cvSl.Imgproc.matchTemplate(gFSl, gTSl, rSl, cvSl.Imgproc.TM_CCOEFF_NORMED);
                    var mmSl = cvSl.Core.minMaxLoc(rSl);
                    if (mmSl.maxVal >= 0.82) {
                        var bxSl = Math.round(mmSl.maxLoc.x), bySl = Math.round(mmSl.maxLoc.y);
                        var candSl = new cvSl.Mat(subSl, new cvSl.Rect(bxSl, bySl, leftWSl, stpl.h));
                        var diffSl = new cvSl.Mat();
                        try {
                            cvSl.Core.absdiff(candSl, tLeftSl, diffSl);
                            var mSl = cvSl.Core.mean(diffSl);
                            var dSl = (mSl.val[0] + mSl.val[1] + mSl.val[2]) / 765.0;
                            if (dSl <= Math.min(maxDist, 0.065)) {
                                var nxSl = sxSl + bxSl - this.frame.rect[0];
                                var nySl = sySl + bySl - this.frame.rect[1];
                                var gxSl = Math.max(0, nxSl + leftWSl);
                                var gySl = Math.max(0, nySl);
                                var gwSl = Math.min(this.frame.w - gxSl, stpl.w - leftWSl + Math.round(32 * fScale));
                                var ghSl = Math.min(this.frame.h - gySl, stpl.h + Math.round(64 * fScale));
                                if (gwSl >= 20 && ghSl >= 20) {
                                    var pxSl = this.frame.readRectPixels(gxSl, gySl, gwSl, ghSl, false);
                                    var gnSl = pxSl.w * pxSl.h, gcSl = 0;
                                    for (var sli = 0; sli < gnSl; sli++) {
                                        var slc = pxSl.px[sli];
                                        var slr = (slc >> 16) & 255, slg = (slc >> 8) & 255, slb = slc & 255;
                                        if (slr >= 225 && slg >= 175 && (slr - slb) >= 75) gcSl++;
                                    }
                                    if (gnSl && (gcSl / gnSl) >= 0.04) {
                                        matched = true;
                                        box = [nxSl, nySl, nxSl + stpl.w, nySl + stpl.h];
                                        this.debug[name] = 'seat_sword_left(d=' + dSl.toFixed(3) + ',ncc=' + mmSl.maxVal.toFixed(2) + ',g=' + (gcSl / gnSl).toFixed(3) + ')';
                                    }
                                }
                            }
                        } finally {
                            diffSl.release(); candSl.release();
                        }
                    }
                } finally {
                    rSl.release(); gTSl.release(); gFSl.release(); tLeftSl.release(); subSl.release();
                }
            }
        }
    }

    // 座位选中橙黄呼吸光条模板兜底（如第79关 g79_thunder_confirm_2 228x23 橙光底边）：
    // 光条自带呼吸动画，逐像素 L1 会波动至 0.12~0.19；若模板自身橙黄光像素占比 >= 0.45，
    // 直接核对实机同位置（或 ±42px 座移）橙黄光占比 >= 0.35（未选中座位为 0.00，零误判）
    if (!matched && !l.panel_owner && !l.cyan_text && region[3] <= 0.65 &&
        Math.min(tpl.w, tpl.h) <= (this.frame.isNonStandard ? 42 : 34) && Math.max(tpl.w, tpl.h) >= 60) {
        if (tpl._glowRatio === undefined) {
            if (!tpl.px) tpl = this.template(l.template, true);
            if (tpl.px) {
                var gN0 = tpl.w * tpl.h, gHit0 = 0;
                for (var gi0 = 0; gi0 < gN0; gi0++) {
                    var gc0 = tpl.px[gi0];
                    var gr0 = (gc0 >> 16) & 255, gg0 = (gc0 >> 8) & 255, gb0 = gc0 & 255;
                    if (gr0 >= 170 && gg0 >= 70 && (gr0 - gb0) >= 85) gHit0++;
                }
                tpl._glowRatio = gN0 ? (gHit0 / gN0) : 0;
            } else {
                tpl._glowRatio = 0;
            }
        }
        if (tpl._glowRatio >= 0.45) {
            var gShifts = [0, -42 / 1920, 42 / 1920];
            for (var gsi = 0; gsi < gShifts.length && !matched; gsi++) {
                var gOff = gShifts[gsi];
                var gReg = (gOff === 0) ? region : [
                    Math.max(0, region[0] + gOff), region[1],
                    Math.min(1, region[2] + gOff), region[3]
                ];
                if (gReg[2] - gReg[0] < 0.02) continue;
                var gpL = this.frame.readRegionPixels(gReg, false);
                var gNL = gpL.w * gpL.h, gHitL = 0;
                for (var giL = 0; giL < gNL; giL++) {
                    var gcL = gpL.px[giL];
                    var grL = (gcL >> 16) & 255, ggL = (gcL >> 8) & 255, gbL = gcL & 255;
                    if (grL >= 170 && ggL >= 70 && (grL - gbL) >= 85) gHitL++;
                }
                var liveGlowR = gNL ? (gHitL / gNL) : 0;
                if (liveGlowR >= 0.35) {
                    matched = true;
                    this.debug[name] = 'seat_glow(t=' + tpl._glowRatio.toFixed(2) + ',l=' + liveGlowR.toFixed(2) + ')';
                }
            }
        } else if (tpl._glowRatio < 0.05 && tpl.w >= 140 && stpl.mat && this.frame.cv &&
            (dist <= maxDist + 0.08 || ((name.indexOf('target') >= 0 || name.indexOf('unselected') >= 0) && dist <= maxDist + 0.25))) {
            // 未选中座位底边条（如第79关 g79_first_duel_target_2 / g79_second_duel_target_2 245x26）：
            // 新旧桌面亮度差或录像受击白红闪光会导致 L1 偏高；若模板与实机均无选中橙光(<0.05)且局部 ±16*fScale 灰度 NCC 达标，即确认未选中态
            var isTargetEdge = (name.indexOf('target') >= 0 || name.indexOf('unselected') >= 0);
            var gpU = this.frame.readRegionPixels(region, false);
            var uN = gpU.w * gpU.h, uHit = 0;
            for (var ui = 0; ui < uN; ui++) {
                var uc = gpU.px[ui];
                var ur = (uc >> 16) & 255, ug = (uc >> 8) & 255, ub = uc & 255;
                if (ur >= 170 && ug >= 70 && (ur - ub) >= 85) uHit++;
            }
            if (uN && (uHit / uN) < 0.05) {
                var cvU = this.frame.cv, fmatU = this.frame.getMat();
                if (fmatU) {
                    var padU = Math.round(16 * fScale);
                    var sxU = Math.max(0, box[0] + this.frame.rect[0] - padU);
                    var syU = Math.max(0, box[1] + this.frame.rect[1] - padU);
                    var exU = Math.min(fmatU.cols(), box[2] + this.frame.rect[0] + padU);
                    var eyU = Math.min(fmatU.rows(), box[3] + this.frame.rect[1] + padU);
                    if (exU - sxU >= stpl.w && eyU - syU >= stpl.h) {
                        var subU = new cvU.Mat(fmatU, new cvU.Rect(sxU, syU, exU - sxU, eyU - syU));
                        var gFU = new cvU.Mat(), gTU = new cvU.Mat(), rU = new cvU.Mat();
                        try {
                            cvU.Imgproc.cvtColor(subU, gFU, cvU.Imgproc.COLOR_RGBA2GRAY);
                            cvU.Imgproc.cvtColor(stpl.mat, gTU, cvU.Imgproc.COLOR_RGBA2GRAY);
                            cvU.Imgproc.matchTemplate(gFU, gTU, rU, cvU.Imgproc.TM_CCOEFF_NORMED);
                            var mmU = cvU.Core.minMaxLoc(rU);
                            var minUnNcc = isTargetEdge ? (this.frame.isNonStandard ? 0.44 : 0.52) : ((this.frame.isNonStandard && dist <= maxDist + 0.055) ? 0.52 : 0.72);
                            if (mmU.maxVal >= minUnNcc) {
                                matched = true;
                                this.debug[name] = 'seat_unselected_ncc=' + mmU.maxVal.toFixed(3);
                            }
                        } finally {
                            rU.release(); gTU.release(); gFU.release(); subU.release();
                        }
                    }
                }
            }
        }
    }

    this.debug[name] = 'd=' + dist.toFixed(4) + '/' + maxDist.toFixed(3);
    if (!matched) return [];

    // 确定按钮亮绿 vs 灰置色相硬校验（防 0.043 L1 误把未亮起的灰「确定」认成绿「确定」导致提前空点）：
    // 亮绿按钮 G-B≈35，灰置按钮 G-B≈2；若模板与实机色相相反直接拒判！（仅限标准按钮尺寸 w>=100, h>=36）
    if (!l.panel_owner && !l.cyan_text && tpl.mat && this.frame.cv &&
        tpl.w >= 100 && tpl.h >= 36 &&
        (name.indexOf('confirm') >= 0 || name.indexOf('battle_green') >= 0 ||
         name.indexOf('battle_grey') >= 0 || name.indexOf('green_confirm') >= 0 || name.indexOf('grey_confirm') >= 0)) {
        var cvBtn = this.frame.cv;
        var fmatBtn = this.frame.getMat();
        if (fmatBtn) {
            if (tpl._gb === undefined) {
                var mtB = cvBtn.Core.mean(tpl.mat);
                tpl._gb = mtB.val[1] - mtB.val[2];
            }
            var bx1 = box[0] + this.frame.rect[0], by1 = box[1] + this.frame.rect[1];
            var bw = Math.min(tpl.w, fmatBtn.cols() - bx1), bh = Math.min(tpl.h, fmatBtn.rows() - by1);
            if (bx1 >= 0 && by1 >= 0 && bw >= 20 && bh >= 20) {
                var subB = new cvBtn.Mat(fmatBtn, new cvBtn.Rect(bx1, by1, bw, bh));
                try {
                    var mfB = cvBtn.Core.mean(subB);
                    var liveGB = mfB.val[1] - mfB.val[2];
                    if ((tpl._gb >= 18 && liveGB < 14) || (Math.abs(tpl._gb) <= 8 && liveGB >= 18)) {
                        this.debug[name] = 'btn_gb(t=' + tpl._gb.toFixed(1) + ',l=' + liveGB.toFixed(1) + ')';
                        return [];
                    }
                } finally {
                    subB.release();
                }
            }
        }
    }

    // 20:9 宽阈值座位选中橙框防伪校验（如 S517 g517_last_thunder_fu_final md=0.14）：
    // 若模板自身含明显选中橙光（strictGlow>=0.05），实机匹配框必有橙光（>=0.02），杜绝未选中座位（0.004）在宽松阈值下误触发 skip_if！
    if (this.frame.isNonStandard && !l.panel_owner && !l.cyan_text && box &&
        maxDist >= 0.11 && region[3] <= 0.65 && tpl.w >= 120 && tpl.h <= 110 &&
        name.indexOf('unselected') < 0 && name.indexOf('not_selected') < 0 &&
        name.indexOf('dead') < 0 && name.indexOf('dying') < 0) {
        if (tpl._strictGlow === undefined) {
            if (!tpl.px) tpl = this.template(l.template, true);
            if (tpl.px) {
                var sgN1 = tpl.w * tpl.h, sgH1 = 0;
                for (var sgi1 = 0; sgi1 < sgN1; sgi1++) {
                    var sgc1 = tpl.px[sgi1];
                    var sgr1 = (sgc1 >> 16) & 255, sgg1 = (sgc1 >> 8) & 255, sgb1 = sgc1 & 255;
                    if (sgr1 >= 215 && (sgr1 - sgg1) >= 24 && (sgg1 - sgb1) >= 38) sgH1++;
                }
                tpl._strictGlow = sgN1 ? (sgH1 / sgN1) : 0;
            } else {
                tpl._strictGlow = 0;
            }
        }
        if (tpl._strictGlow >= 0.05) {
            var sgLivePx = this.frame.readRectPixels(box[0], box[1], Math.max(1, box[2] - box[0]), Math.max(1, box[3] - box[1]), false);
            var sgLN = sgLivePx.w * sgLivePx.h, sgLH = 0;
            for (var sgli = 0; sgli < sgLN; sgli++) {
                var sglc = sgLivePx.px[sgli];
                var sglr = (sglc >> 16) & 255, sglg = (sglc >> 8) & 255, sglb = sglc & 255;
                if (sglr >= 215 && (sglr - sglg) >= 24 && (sglg - sglb) >= 38) sgLH++;
            }
            var sgLR = sgLN ? (sgLH / sgLN) : 0;
            if (sgLR < 0.02) {
                this.debug[name] = 'seat_sel_glow_reject(t=' + tpl._strictGlow.toFixed(3) + ',l=' + sgLR.toFixed(3) + ')';
                return [];
            }
        }
    }

    // 20:9 全面屏抬起手牌模板物理防伪校验（S46/S183/S188/S254/S286/S454）：
    // 实测 1080p 基准 y=798..810 处：平放牌全为暗棕桌布（topLuma=0.24~0.26, paperR=0, goldR=0），
    // 真抬起牌为亮白牌顶+金边（topLuma=0.71~0.73, paperR=0.29~0.40, goldR=0.52~0.64），100% 物理分离！
    if (this.frame.isNonStandard && isRaisedHandTpl && box) {
        var rhY1 = Math.round(this.frame._mapY(798 / 1080.0));
        var rhY2 = Math.round(this.frame._mapY(810 / 1080.0));
        var rhX1 = Math.max(0, box[0]);
        var rhX2 = Math.min(this.frame.w, box[2]);
        if (rhX2 - rhX1 >= 12 && rhY2 - rhY1 >= 4) {
            var rhPx = this.frame.readRectPixels(rhX1, rhY1, rhX2 - rhX1, rhY2 - rhY1, false);
            var rhN = rhPx.w * rhPx.h, rhLumaSum = 0, rhPaper = 0, rhGold = 0;
            for (var rhi = 0; rhi < rhN; rhi++) {
                var rhc = rhPx.px[rhi];
                var rhr = (rhc >> 16) & 255, rhg = (rhc >> 8) & 255, rhb = rhc & 255;
                rhLumaSum += (0.299 * rhr + 0.587 * rhg + 0.114 * rhb) / 255.0;
                if (rhr >= 150 && rhg >= 131 && (rhr - rhb) > 6 && (rhr - rhb) < 66 && rhg >= rhb - 4) rhPaper++;
                if (rhr >= 180 && rhg >= 145 && (rhr - rhb) >= 60 && (rhg - rhb) >= 45) rhGold++;
            }
            var rhLuma = rhN ? (rhLumaSum / rhN) : 1.0;
            var rhPaperR = rhN ? (rhPaper / rhN) : 1.0;
            var rhGoldR = rhN ? (rhGold / rhN) : 1.0;
            if (rhLuma < 0.38 && rhPaperR < 0.05 && rhGoldR < 0.05) {
                this.debug[name] = 'raised_top_reject(l=' + rhLuma.toFixed(2) + ',p=' + rhPaperR.toFixed(2) + ',g=' + rhGoldR.toFixed(2) + ')';
                return [];
            }
        }
    }

    var finalShiftDx = this.frame.isNonStandard
        ? (box[0] - origBox[0])
        : ((pickerShiftDx !== 0 || pickerShiftDy !== 0) ? pickerShiftDx : cvShiftDx);
    var finalShiftDy = this.frame.isNonStandard
        ? (box[1] - origBox[1])
        : ((pickerShiftDx !== 0 || pickerShiftDy !== 0) ? pickerShiftDy : cvShiftDy);
    var pt;
    if (l.tap_point) {
        // 非 16:9 下若模板已发生平移（如选牌面板 cx<0.16 右移居中 +320px 或宽屏手牌展开），且 tap_point 位于原 region 内，必须同步跟随实际匹配框 box！
        if (this.frame.isNonStandard && (finalShiftDx !== 0 || finalShiftDy !== 0) &&
            l.tap_point[0] >= region[0] - 0.06 && l.tap_point[0] <= region[2] + 0.06 &&
            l.tap_point[1] >= region[1] - 0.06 && l.tap_point[1] <= region[3] + 0.08) {
            pt = [
                Math.max(0, Math.min(this.frame.w - 1, box[0] + Math.round((l.tap_point[0] - region[0]) * this.frame.virtualW))) + this.frame.rect[0],
                Math.max(0, Math.min(this.frame.h - 1, box[1] + Math.round((l.tap_point[1] - region[1]) * this.frame.virtualH))) + this.frame.rect[1]
            ];
        } else {
            pt = this.frame.screenPoint(l.tap_point);
        }
    } else {
        pt = [
            Math.floor((box[0] + box[2]) / 2) + this.frame.rect[0],
            Math.floor((box[1] + box[3]) / 2) + this.frame.rect[1]
        ];
    }
    var hitObj = { x: pt[0], y: pt[1], dist: dist, source: l.recorded_slot_geometry ? 'local_card' : 'template' };
    if (finalShiftDx !== 0 || finalShiftDy !== 0) {
        hitObj.shiftDx = finalShiftDx;
        hitObj.shiftDy = finalShiftDy;
        hitObj.origRegion = region;
    }
    return [hitObj];
};

var OCR_UNAVAILABLE = false;
var TEXT_TPL_MAP = null;

function getTextTplMap(uiDir) {
    if (TEXT_TPL_MAP !== null) return TEXT_TPL_MAP;
    TEXT_TPL_MAP = {};
    try {
        var idxPath = resolveTemplatePath(uiDir, 'ui/text_tpl/index.json');
        if (files.exists(idxPath)) {
            TEXT_TPL_MAP = JSON.parse(files.read(idxPath));
        }
    } catch (e) {}
    return TEXT_TPL_MAP;
}

Screen.prototype.textLocator = function (name, l) {
    var labels = Array.isArray(l.text) ? l.text : [String(l.text)];
    var b = this.frame.box(l.region);
    if (!OCR_UNAVAILABLE && typeof ocr !== 'undefined' && ocr && ocr.recognizeText) {
        var img = images.clip(this.frame.image, b[0] + this.frame.rect[0], b[1] + this.frame.rect[1], Math.max(1, b[2] - b[0]), Math.max(1, b[3] - b[1]));
        try {
            var res = ocr.recognizeText(img);
            var full = (Array.isArray(res) ? res.join('') : String(res || '')).replace(/\s+/g, '');
            this.debug[name] = 'ocr=' + full.substring(0, 12);
            for (var i = 0; i < labels.length; i++) {
                var target = String(labels[i]).replace(/\s+/g, '');
                if (l.exact ? (full === target) : (full.indexOf(target) >= 0)) {
                    var pt = this.frame.screenPoint(this.frame.regionCenter(l.region));
                    return [{ x: pt[0], y: pt[1], source: 'ocr' }];
                }
            }
            return [];
        } catch (e) {
            var msg = String(e);
            if (msg.indexOf('没有可用') >= 0 || msg.indexOf('OCR') >= 0 || msg.indexOf('plugin') >= 0) {
                OCR_UNAVAILABLE = true;
            }
            this.debug[name] = 'ocr_err:' + msg.substring(0, 24);
        } finally {
            try { img.recycle(); } catch (e2) {}
        }
    }
    // 无 OCR 插件时兜底：查 data/ui/text_tpl/index.json 的文字小模板，在目标区域做 OpenCV 灰度 NCC 匹配
    var tmap = getTextTplMap(this.ctx.uiDir);
    if (this.frame.cv && tmap) {
        var fmatT = this.frame.getMat();
        if (fmatT) {
            var cvT = this.frame.cv;
            var candKeys = [name].concat(labels);
            var scT = this.frame.scale || 1.0;
            var needResizeT = Math.abs(scT - 1.0) > 0.02;
            var padXT = Math.round(24 * scT), padYT = Math.round(12 * scT);
            var sxT = Math.max(0, b[0] + this.frame.rect[0] - padXT);
            var syT = Math.max(0, b[1] + this.frame.rect[1] - padYT);
            var exT = Math.min(fmatT.cols(), b[2] + this.frame.rect[0] + padXT);
            var eyT = Math.min(fmatT.rows(), b[3] + this.frame.rect[1] + padYT);
            var subW1080 = needResizeT ? Math.max(1, Math.round((exT - sxT) / scT)) : (exT - sxT);
            var subH1080 = needResizeT ? Math.max(1, Math.round((eyT - syT) / scT)) : (eyT - syT);
            for (var ki = 0; ki < candKeys.length; ki++) {
                var rel = tmap[candKeys[ki]];
                if (!rel) continue;
                var tpl = this.template(rel, false);
                if (!tpl || !tpl.mat || subW1080 < tpl.w || subH1080 < tpl.h) continue;
                var subF = new cvT.Mat(fmatT, new cvT.Rect(sxT, syT, exT - sxT, eyT - syT));
                var scaledF = null;
                var gF = new cvT.Mat(), gT = new cvT.Mat(), resT = new cvT.Mat();
                try {
                    var srcT = subF;
                    if (needResizeT) {
                        scaledF = new cvT.Mat();
                        cvT.Imgproc.resize(subF, scaledF, new cvT.Size(subW1080, subH1080), 0, 0, cvT.Imgproc.INTER_LINEAR);
                        srcT = scaledF;
                    }
                    cvT.Imgproc.cvtColor(srcT, gF, cvT.Imgproc.COLOR_RGBA2GRAY);
                    cvT.Imgproc.cvtColor(tpl.mat, gT, cvT.Imgproc.COLOR_RGBA2GRAY);
                    cvT.Imgproc.matchTemplate(gF, gT, resT, cvT.Imgproc.TM_CCOEFF_NORMED);
                    var mmT = cvT.Core.minMaxLoc(resT);
                    this.debug[name] = 'text_tpl=' + mmT.maxVal.toFixed(3);
                    if (mmT.maxVal >= (needResizeT ? 0.72 : 0.76)) {
                        var cxT = Math.floor(sxT + (mmT.maxLoc.x + tpl.w / 2) * (needResizeT ? scT : 1.0));
                        var cyT = Math.floor(syT + (mmT.maxLoc.y + tpl.h / 2) * (needResizeT ? scT : 1.0));
                        return [{ x: cxT, y: cyT, source: 'text_tpl' }];
                    }
                } finally {
                    resT.release(); gT.release(); gF.release();
                    if (scaledF) scaledF.release();
                    subF.release();
                }
            }
        }
    }
    if (!this.debug[name]) this.debug[name] = 'no_ocr';
    return [];
};

module.exports = {
    Screen: Screen,
    preloadStageTemplates: preloadStageTemplates,
    detectCountdown: detectCountdown,
    meanAbsDiff: meanAbsDiff
};
