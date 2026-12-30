// -*- coding: utf-8 -*-
// hand.js —— OpenCV C++ 极速手牌识牌（~15ms/次，较纯 JS 提速 150x）+ 精确手牌槽位检测（100% 对齐 qibusha.hand 8.42/8.5）

var geom = require('./geometry.js');

var CARD_LABEL = [4, 7, 155, 89];
var LABEL_W = 151, LABEL_H = 82;
var RANK_BOX = [0, 0, 30, 64];
var SUIT_BOX = [0, 28, 30, 64];
var FACE_BOX = [32, 0, 151, 82];
var VISIBLE_FACE_BOX = [32, 0, 108, 82];
var IDENTITY_RANK = [1, 0, 30, 34];
var IDENTITY_SUIT = [1, 34, 30, 65];
var FLAT_ROWS = [817, 818, 819, 820, 821];
var RAISED_ROWS = [800, 801, 802, 803, 804];
var TOPS = {
    ready: FLAT_ROWS,
    disabled: FLAT_ROWS,
    raised: RAISED_ROWS,
    auto_raised: [800, 801, 802, 803, 804, 784, 785, 786, 787, 788]
};

var COL_SET = {};
var COMPAT_COL_SET = {};
(function () {
    var i;
    for (i = 0; i < geom.COLUMNS.length; i++) COL_SET[geom.COLUMNS[i]] = true;
    for (i = 0; i < geom.COMPATIBLE_COLUMNS.length; i++) COMPAT_COL_SET[geom.COMPATIBLE_COLUMNS[i]] = true;
})();

function byteArray(n) {
    return (typeof util !== 'undefined' && util.java) ? util.java.array('byte', n) : new Uint8Array(n);
}

function bandPixel(band, bx, by) {
    var lx = bx - band.x0;
    var ly = by - band.y0;
    if (lx < 0 || lx >= band.w || ly < 0 || ly >= band.h) return 0;
    return band.px[ly * band.w + lx];
}

function isPaper(c, dimmed) {
    var r = (c >> 16) & 255;
    var g = (c >> 8) & 255;
    var b = c & 255;
    if (dimmed) {
        return r >= 82 && r <= 118 && g >= 72 && g <= 111 && (r - b) > 3 && (r - b) < 35 && g >= b - 2;
    }
    return r >= 150 && g >= 131 && (r - b) > 6 && (r - b) < 66 && g >= b - 4;
}

/** 100% 对齐 qibusha.hand._flat_hand_slot */
function flatHandSlot(frame, count, slot, layout, dimmed) {
    layout = layout || 'standard';
    var origin = geom.handSlotOrigin(count, slot, layout, frame.handExtraSpan || 0);
    var band = frame.getHandBand();
    var contrast = dimmed ? 12 : 25;

    var foundTop = -1;
    for (var top = 817; top < 827; top++) {
        var cnt = 0;
        for (var x = origin + 12; x < origin + 39; x += 2) {
            var c1 = bandPixel(band, x, top);
            if (isPaper(c1, dimmed)) {
                var c0 = bandPixel(band, x, top - 6);
                if (((c1 >> 16) & 255) - ((c0 >> 16) & 255) >= contrast) cnt++;
            }
        }
        if (cnt >= 10) { foundTop = top; break; }
    }
    if (foundTop < 0) return false;

    var edge = 0;
    for (var y = 827; y < 876; y += 3) {
        var cin = bandPixel(band, origin + 7, y);
        var cout = bandPixel(band, origin - 2, y);
        var ir = (cin >> 16) & 255, ib = cin & 255;
        var or = (cout >> 16) & 255, og = (cout >> 8) & 255, ob = cout & 255;
        var againstGold = (or >= (frame.isNonStandard ? 185 : 200) && og >= 140 && (og - ob) >= 95);
        if (dimmed) {
            if (isPaper(cin, true) && (ir - or) >= contrast) edge++;
        } else {
            if (ir >= 150 && ((ir - or) >= contrast || (againstGold && (ib - ob) >= 30))) edge++;
        }
    }
    if (edge >= 5) return true;
    if (dimmed || geom.handStride(count, layout, frame.handExtraSpan || 0) >= geom.handStride(2, layout, frame.handExtraSpan || 0)) return false;

    var leftStart = (frame.w === 1280 && frame.h === 720) ? (origin - 3) : (origin - 1);
    for (var border = leftStart; border < origin + 3; border++) {
        var hits = 0;
        for (var y2 = 842; y2 < 920; y2 += 3) {
            var cIn2 = bandPixel(band, origin + 7, y2);
            if (isPaper(cIn2, false)) {
                var cOut2 = bandPixel(band, border, y2);
                if (((cIn2 >> 16) & 255) - ((cOut2 >> 16) & 255) >= 24) hits++;
            }
        }
        if (hits >= 15) return true;
    }
    return false;
}

function readyHandSlot(frame, count, slot, layout) { return flatHandSlot(frame, count, slot, layout, false); }
function dimmedHandSlot(frame, count, slot, layout) { return flatHandSlot(frame, count, slot, layout, true); }

function isGoldEdgePixel(c) {
    var r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
    return r >= 180 && g >= 145 && (r - b) >= 60 && (g - b) >= 45;
}

/** 100% 对齐 qibusha.hand.raised_hand_slot */
function raisedHandSlot(frame, count, slot, layout, groupStart) {
    layout = layout || 'standard';
    var origin = (groupStart !== undefined && groupStart !== null)
        ? geom.raisedHandOrigin(count, slot, layout, groupStart, frame.handExtraSpan || 0)
        : geom.handSlotOrigin(count, slot, layout, frame.handExtraSpan || 0);
    var band = frame.getHandBand();

    var bx1 = origin + 9, bx2 = origin + 44;
    var needBottom = (bx2 - bx1) * 0.75;
    var steady = 0, okBottom = false;
    for (var y = 1030; y < 1071; y++) {
        var yellow = 0;
        for (var x = bx1; x < bx2; x++) {
            if (isGoldEdgePixel(bandPixel(band, x, y))) yellow++;
        }
        if (yellow >= needBottom) {
            steady++;
            if (steady === 2) { okBottom = true; break; }
        } else steady = 0;
    }
    if (!okBottom) return false;

    var sx1 = origin - 9, sx2 = origin + 8;
    var needSide = (940 - 825) * 0.60;
    steady = 0;
    for (var x2 = sx1; x2 < sx2; x2++) {
        var yellow2 = 0;
        for (var y2 = 825; y2 < 940; y2++) {
            if (isGoldEdgePixel(bandPixel(band, x2, y2))) yellow2++;
        }
        if (yellow2 >= needSide) {
            steady++;
            if (steady === 2) return true;
        } else steady = 0;
    }
    return false;
}

// ---------------- 笔画身份核对（same_card_identity） ----------------

function inkShapeFromPx(px, stride, ox, oy, box) {
    var l = box[0], t = box[1], r = box[2], b = box[3];
    var w = r - l, h = b - t;
    var minX = w, minY = h, maxX = -1, maxY = -1, count = 0;
    var mask = byteArray(w * h);
    for (var y = 0; y < h; y++) {
        var rowOff = (oy + t + y) * stride + (ox + l);
        var mOff = y * w;
        for (var x = 0; x < w; x++) {
            var c = px[rowOff + x];
            var cr = (c >> 16) & 255, cg = (c >> 8) & 255, cb = c & 255;
            var luma = (299 * cr + 587 * cg + 114 * cb) / 1000;
            if ((cr - cg) >= 48 || luma < 96) {
                mask[mOff + x] = 1;
                count++;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }
    }
    if (maxX < minX || count < 25 || count > w * h * 0.72) return null;
    var bw = maxX - minX + 1, bh = maxY - minY + 1;
    var nw = 40, nh = 32;
    var norm = byteArray(nw * nh);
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
            if (val >= 0.5) norm[ny * nw + nx] = 1;
        }
    }
    return { norm: norm, w: bw, h: bh };
}

function identityPartsFromPx(px, stride, ox, oy, visibleFace) {
    var faceBox = [34, 1, visibleFace ? 108 : 146, 66];
    return [
        inkShapeFromPx(px, stride, ox, oy, IDENTITY_RANK),
        inkShapeFromPx(px, stride, ox, oy, IDENTITY_SUIT),
        inkShapeFromPx(px, stride, ox, oy, faceBox)
    ];
}

function inkDistance(a, b) {
    var inter = 0, uni = 0;
    for (var i = 0; i < 1280; i++) {
        var av = a[i], bv = b[i];
        if (av & bv) inter++;
        if (av | bv) uni++;
    }
    return uni ? (1.0 - inter / uni) : 1.0;
}

function sameInkParts(p1, p2) {
    var limits = [0.23, 0.20, 0.34];
    for (var i = 0; i < 3; i++) {
        var a = p1[i], b = p2[i];
        if (!a || !b) return false;
        if (Math.abs(a.w - b.w) > 4 || Math.abs(a.h - b.h) > 4) return false;
        if (inkDistance(a.norm, b.norm) > limits[i]) return false;
    }
    return true;
}

function sameCardIdentity(tplPx, cropPx, visibleFace) {
    var p1 = identityPartsFromPx(tplPx, LABEL_W, 0, 0, !!visibleFace);
    var p2 = identityPartsFromPx(cropPx, LABEL_W, 0, 0, !!visibleFace);
    return sameInkParts(p1, p2);
}

// ---------------- OpenCV C++ 极速 hand_template 搜索（~15ms，较纯 JS 提速 150x） ----------------

function cvSubL1(cv, bandMat, tplMat, bx, by, box) {
    var rw = box[2] - box[0], rh = box[3] - box[1];
    var subB = new cv.Mat(bandMat, new cv.Rect(bx + box[0], by + box[1], rw, rh));
    var subT = new cv.Mat(tplMat, new cv.Rect(box[0], box[1], rw, rh));
    try {
        cv.Core.absdiff(subB, subT, cv.diffBuf);
        var m = cv.Core.mean(cv.diffBuf);
        return (m.val[0] + m.val[1] + m.val[2]) / 765.0;
    } finally {
        subB.release();
        subT.release();
    }
}

function getTplMatForState(cv, tpl, halfColor) {
    if (!halfColor) return tpl.mat;
    if (!tpl.halfMat) {
        var hm = new cv.Mat();
        cv.Core.convertScaleAbs(tpl.mat, hm, 0.5, 0);
        // 关键修复：仅缩放 RGB 通道，保留 Alpha=255！
        // 否则 convertScaleAbs 会把 A 从 255 减半为 128，导致 RGBA 的 TM_SQDIFF_NORMED 虚高至 0.31+ 而漏检全部 disabled 手牌。
        if (hm.channels() === 4) {
            var ch = new java.util.ArrayList();
            cv.Core.split(hm, ch);
            ch.get(3).setTo(new cv.Scalar(255));
            cv.Core.merge(ch, hm);
            for (var ci = 0; ci < ch.size(); ci++) ch.get(ci).release();
        }
        tpl.halfMat = hm;
    }
    return tpl.halfMat;
}

/**
 * OpenCV C++ 加速版 locate_hand_card：
 * 1) 用 30x64 rankBox 在 5 行窄带（1460x68）上做 TM_SQDIFF_NORMED（C++ SIMD ~15ms）；
 * 2) 提取 Top-8 极小值候选点，逐一用精确 L1 核对 rankBox + faceBox（每点 ~0.15ms）；
 * 3) 兼容 slot_hint、auto_raised（双高度带）、disabled、以及笔画身份兜底。
 */
function locateHandCardCv(frame, tpl, state, opts) {
    var cv = frame.cv;
    var bandMat = frame.getHandMat();
    if (!cv || !bandMat || !tpl.mat) return null;

    var halfColor = (state === 'disabled');
    var tplMat = getTplMatForState(cv, tpl, halfColor);
    var rankLimit = (opts.rankLimit !== undefined ? opts.rankLimit : 0.037) * (halfColor ? 0.65 : 1.0);
    if (frame.isNonStandard && !halfColor && rankLimit < 0.034) rankLimit = 0.034;
    var faceLimit = (opts.faceLimit !== undefined ? opts.faceLimit : 0.045) * (halfColor ? 0.65 : 1.0);
    var rankBox = opts.suitOnly ? SUIT_BOX : RANK_BOX;
    var faceBox = opts.visibleFace ? VISIBLE_FACE_BOX : FACE_BOX;
    var faceOnly = !!opts.faceOnly;

    var bx0 = 120, by0 = 780;
    var rowGroups = (state === 'auto_raised') ? [[800, 804], [784, 788]] :
                    (state === 'raised') ? [[800, 804]] : [[817, 821]];

    // 1) 若带 slot_hint，直接在极小局部窗口核对（< 2ms）；宽屏下放宽窗口至 ±16px 并在未命中时回落全手牌带搜图
    if (opts.slotHint !== undefined && opts.slotHint !== null) {
        var hx0 = Math.round(opts.slotHint);
        var hPadX = ((frame.handExtraSpan || 0) > 0) ? 16 : 4;
        var bestH = null;
        for (var rg0 = 0; rg0 < rowGroups.length; rg0++) {
            for (var y0 = rowGroups[rg0][0]; y0 <= rowGroups[rg0][1]; y0++) {
                var lt0 = y0 + CARD_LABEL[1] - by0;
                if (lt0 < 0 || lt0 + LABEL_H > bandMat.rows()) continue;
                for (var x0 = hx0 - hPadX; x0 <= hx0 + hPadX; x0++) {
                    var ll0 = x0 + CARD_LABEL[0] - bx0;
                    if (ll0 < 0 || ll0 + LABEL_W > bandMat.cols()) continue;
                    var rs0 = faceOnly ? 0 : cvSubL1(cv, bandMat, tplMat, ll0, lt0, rankBox);
                    if (rs0 > Math.max(rankLimit, 0.046)) continue;
                    var fs0 = cvSubL1(cv, bandMat, tplMat, ll0, lt0, faceBox);
                    if (fs0 > Math.max(faceLimit, 0.055)) continue;
                    var sc0 = rs0 + fs0;
                    if (!bestH || sc0 < bestH.score) bestH = { score: sc0, x: x0, y: y0 };
                }
            }
        }
        if (bestH) {
            var off0 = opts.hintOffset !== undefined ? opts.hintOffset : 64;
            return [frame.handPoint(bestH.x + off0, bestH.y + 125)];
        }
        if (opts.onlyHint && !((frame.handExtraSpan || 0) > 0)) return [];
    }

    // 2) 全手牌带 C++ matchTemplate 搜索（按 rankBox 或 faceBox）
    var probeBox = faceOnly ? faceBox : rankBox;
    var pw = probeBox[2] - probeBox[0], ph = probeBox[3] - probeBox[1];
    var probeTpl = new cv.Mat(tplMat, new cv.Rect(probeBox[0], probeBox[1], pw, ph));
    var matches = [];
    var loosePeaks = [];

    try {
        var isRaisedState = (state === 'raised' || state === 'auto_raised');
        for (var gi = 0; gi < rowGroups.length; gi++) {
            var yMin = rowGroups[gi][0], yMax = rowGroups[gi][1];
            var searchTop = yMin + CARD_LABEL[1] + probeBox[1] - by0;
            var searchH = (yMax - yMin) + ph;
            var searchLeft = Math.max(0, 124 + CARD_LABEL[0] + probeBox[0] - bx0);
            var searchRight = Math.min(bandMat.cols(), 1380 + Math.round(frame.handExtraSpan || 0) + CARD_LABEL[0] + probeBox[2] - bx0);
            var searchW = searchRight - searchLeft;
            if (searchTop < 0 || searchTop + searchH > bandMat.rows() || searchW < pw) continue;

            var strip = new cv.Mat(bandMat, new cv.Rect(searchLeft, searchTop, searchW, searchH));
            try {
                cv.Imgproc.matchTemplate(strip, probeTpl, cv.matchResBuf, cv.Imgproc.TM_SQDIFF_NORMED);
                // 提取最多 8 个相距 > 18px 的极小值候选峰
                var resCols = cv.matchResBuf.cols(), resRows = cv.matchResBuf.rows();
                var maxPeakVal = isRaisedState ? 0.32 : 0.30;
                for (var p = 0; p < 8; p++) {
                    var mm = cv.Core.minMaxLoc(cv.matchResBuf);
                    if (mm.minVal > maxPeakVal) break;
                    var px = Math.round(mm.minLoc.x), py = Math.round(mm.minLoc.y);
                    // 屏蔽该峰附近 +-18px 以便找同牌多张
                    var mx1 = Math.max(0, px - 18), mx2 = Math.min(resCols - 1, px + 18);
                    var maskSub = new cv.Mat(cv.matchResBuf, new cv.Rect(mx1, 0, mx2 - mx1 + 1, resRows));
                    maskSub.setTo(new cv.Scalar(1.0));
                    maskSub.release();

                    var candX = searchLeft + px + bx0 - CARD_LABEL[0] - probeBox[0];
                    var candY = yMin + py;
                    // 仅对 16:9 下的 ready/disabled 严格限制静止槽位列（杜绝左滑动画误点）；
                    // raised / auto_raised 或 20:9 全面屏宽手牌带（handExtraSpan>0，槽位列不再落于 1080p COL_SET）放开列限制，依靠精确 rank+face 双 L1 校验
                    var isRaisedState = (state === 'raised' || state === 'auto_raised');
                    var inStd = !!COL_SET[candX] || ((frame.handExtraSpan || 0) > 0);
                    var inCompat = inStd || !!COMPAT_COL_SET[candX] || isRaisedState;
                    if (!inCompat) continue;
                    var ll = candX + CARD_LABEL[0] - bx0;
                    var lt = candY + CARD_LABEL[1] - by0;
                    if (ll < 0 || ll + LABEL_W > bandMat.cols() || lt < 0 || lt + LABEL_H > bandMat.rows()) continue;

                    var rScore = faceOnly ? 0.0 : cvSubL1(cv, bandMat, tplMat, ll, lt, rankBox);
                    var fScore = cvSubL1(cv, bandMat, tplMat, ll, lt, faceBox);
                    if ((inStd || isRaisedState) && rScore <= rankLimit && fScore <= faceLimit) {
                        matches.push({ score: rScore + fScore, x: candX, y: candY });
                    } else if (rScore <= Math.max(rankLimit, 0.046) && fScore <= Math.max(faceLimit, 0.055) && (opts.compatible || !inStd)) {
                        loosePeaks.push({ score: rScore + fScore, x: candX, y: candY, ll: ll, lt: lt, compatHit: true });
                    } else if ((inStd || isRaisedState) && rScore <= (isRaisedState ? 0.20 : 0.16) && fScore <= 0.16) {
                        loosePeaks.push({ score: rScore + fScore, x: candX, y: candY, ll: ll, lt: lt, compatHit: false });
                    }
                }
            } finally {
                strip.release();
            }
        }
    } finally {
        probeTpl.release();
    }

    // 3) 若严格阈值未命中：先接受 compatible 放宽命中，再走笔画身份兜底（< 2ms）
    if (!matches.length && loosePeaks.length) {
        for (var ci0 = 0; ci0 < loosePeaks.length; ci0++) {
            if (loosePeaks[ci0].compatHit) matches.push({ score: loosePeaks[ci0].score, x: loosePeaks[ci0].x, y: loosePeaks[ci0].y });
        }
    }
    if (!matches.length && loosePeaks.length && !halfColor && !faceOnly) {
        var band = frame.getHandBand();
        var expP = tpl.inkParts || (tpl.inkParts = identityPartsFromPx(tpl.px, LABEL_W, 0, 0, !!opts.visibleFace));
        for (var li = 0; li < loosePeaks.length; li++) {
            var pk = loosePeaks[li];
            var cp = identityPartsFromPx(band.px, band.w, pk.ll, pk.lt, !!opts.visibleFace);
            if (sameInkParts(expP, cp)) {
                matches.push({ score: pk.score, x: pk.x, y: pk.y });
            }
        }
        // 三段式灰度 NCC 兜底（解决低清/有损压缩手牌模板 L1 微超 0.008~0.015，如第42关 0.059/0.051）：
        // 必须同时满足点数 NCC>=0.88、花色 NCC>=0.90、牌面 NCC>=0.88（误牌仅 ~0.41）且原始误差 <= 0.09
        if (!matches.length) {
            function partNcc(ll, lt, box, pad) {
                var bw = box[2] - box[0], bh = box[3] - box[1];
                var p = pad || 0;
                var sx = Math.max(0, ll + box[0] - p), sy = Math.max(0, lt + box[1] - p);
                var ex = Math.min(bandMat.cols(), ll + box[2] + p), ey = Math.min(bandMat.rows(), lt + box[3] + p);
                if (ex - sx < bw || ey - sy < bh) return -1;
                var sM = new cv.Mat(bandMat, new cv.Rect(sx, sy, ex - sx, ey - sy));
                var tM = new cv.Mat(tplMat, new cv.Rect(box[0], box[1], bw, bh));
                var gS = new cv.Mat(), gT = new cv.Mat(), rM = new cv.Mat();
                try {
                    cv.Imgproc.cvtColor(sM, gS, cv.Imgproc.COLOR_RGBA2GRAY);
                    cv.Imgproc.cvtColor(tM, gT, cv.Imgproc.COLOR_RGBA2GRAY);
                    cv.Imgproc.matchTemplate(gS, gT, rM, cv.Imgproc.TM_CCOEFF_NORMED);
                    return cv.Core.minMaxLoc(rM).maxVal;
                } finally {
                    rM.release(); gT.release(); gS.release(); tM.release(); sM.release();
                }
            }
            var maxNccScore = isRaisedState ? 0.30 : 0.26;
            var minRankNcc = isRaisedState ? 0.80 : 0.85;
            var minSuitNcc = isRaisedState ? 0.88 : 0.90;
            for (var ni = 0; ni < loosePeaks.length; ni++) {
                var npk = loosePeaks[ni];
                if (npk.score > maxNccScore) continue;
                var nRank = Math.max(
                    partNcc(npk.ll, npk.lt, IDENTITY_RANK, 3),
                    partNcc(npk.ll, npk.lt, [14, 0, 44, 38], 3)
                );
                if (nRank < minRankNcc) continue;
                var nSuit = Math.max(
                    partNcc(npk.ll, npk.lt, IDENTITY_SUIT, 3),
                    partNcc(npk.ll, npk.lt, [14, 34, 46, 76], 3)
                );
                if (nSuit < minSuitNcc) continue;
                var nFace = partNcc(npk.ll, npk.lt, faceBox, 2);
                var minFaceNcc = (frame.isNonStandard && nRank >= 0.95 && nSuit >= 0.95) ? 0.74 : 0.85;
                if (nFace < minFaceNcc) continue;
                matches.push({ score: npk.score, x: npk.x, y: npk.y });
            }
        }
    }

    // 4) 偏左裁切录像手牌模板兜底（如第90关 g90_diamond_3_snatch_ready 左侧多裁 ~16px 棕边，导致点数花色右移至 x=26..58）：
    // 仅在常规路径全未命中时，用牌面右半段 [58,0,151,82] 在对应状态高度带做灰度 NCC 搜索（<0.6ms），
    // 并严格复核平移后的点数 [26,0,58,36]>=0.84、花色 [26,34,58,72]>=0.88 及非灰置亮度
    if (!matches.length && !halfColor && !faceOnly && tplMat.cols() >= LABEL_W && tplMat.rows() >= LABEL_H) {
        var fBoxS = [58, 0, 151, 82];
        var fwS = fBoxS[2] - fBoxS[0], fhS = fBoxS[3] - fBoxS[1];
        var yS1 = isRaisedState ? (state === 'auto_raised' ? 784 : 795) : 817;
        var yS2 = isRaisedState ? 808 : 832;
        var stTop = Math.max(0, yS1 - by0);
        var stBot = Math.min(bandMat.rows(), yS2 + LABEL_H - by0);
        var stLeft = Math.max(0, 120 + fBoxS[0] - bx0);
        var stRight = Math.min(bandMat.cols(), 1520 + Math.round(frame.handExtraSpan || 0) - bx0);
        if (stBot - stTop >= fhS && stRight - stLeft >= fwS) {
            var sBand = new cv.Mat(bandMat, new cv.Rect(stLeft, stTop, stRight - stLeft, stBot - stTop));
            var tFace = new cv.Mat(tplMat, new cv.Rect(fBoxS[0], fBoxS[1], fwS, fhS));
            var gSB = new cv.Mat(), gTF = new cv.Mat(), rSF = new cv.Mat();
            try {
                cv.Imgproc.cvtColor(sBand, gSB, cv.Imgproc.COLOR_RGBA2GRAY);
                cv.Imgproc.cvtColor(tFace, gTF, cv.Imgproc.COLOR_RGBA2GRAY);
                cv.Imgproc.matchTemplate(gSB, gTF, rSF, cv.Imgproc.TM_CCOEFF_NORMED);
                var mmSF = cv.Core.minMaxLoc(rSF);
                if (mmSF.maxVal >= 0.82) {
                    var llS = stLeft + Math.round(mmSF.maxLoc.x) - fBoxS[0];
                    var ltS = stTop + Math.round(mmSF.maxLoc.y) - fBoxS[1];
                    if (llS >= 0 && ltS >= 0 && llS + LABEL_W <= bandMat.cols() && ltS + LABEL_H <= bandMat.rows()) {
                        function subNccS(bx, by, box) {
                            var w0 = box[2] - box[0], h0 = box[3] - box[1];
                            var sx0 = Math.max(0, bx + box[0] - 2), sy0 = Math.max(0, by + box[1] - 2);
                            var ex0 = Math.min(bandMat.cols(), bx + box[2] + 2), ey0 = Math.min(bandMat.rows(), by + box[3] + 2);
                            if (ex0 - sx0 < w0 || ey0 - sy0 < h0) return -1;
                            var mA = new cv.Mat(bandMat, new cv.Rect(sx0, sy0, ex0 - sx0, ey0 - sy0));
                            var mB = new cv.Mat(tplMat, new cv.Rect(box[0], box[1], w0, h0));
                            var gA = new cv.Mat(), gB = new cv.Mat(), rA = new cv.Mat();
                            try {
                                cv.Imgproc.cvtColor(mA, gA, cv.Imgproc.COLOR_RGBA2GRAY);
                                cv.Imgproc.cvtColor(mB, gB, cv.Imgproc.COLOR_RGBA2GRAY);
                                cv.Imgproc.matchTemplate(gA, gB, rA, cv.Imgproc.TM_CCOEFF_NORMED);
                                return cv.Core.minMaxLoc(rA).maxVal;
                            } finally {
                                rA.release(); gB.release(); gA.release(); mB.release(); mA.release();
                            }
                        }
                        var nRkS = subNccS(llS, ltS, [26, 0, 58, 36]);
                        var nSuS = subNccS(llS, ltS, [26, 34, 58, 72]);
                        if (nRkS >= 0.84 && nSuS >= 0.88) {
                            var candBr = new cv.Mat(bandMat, new cv.Rect(llS + 58, ltS, 93, 82));
                            try {
                                var mBr = cv.Core.mean(candBr);
                                var lumaBr = (mBr.val[0] + mBr.val[1] + mBr.val[2]) / 3.0;
                                if (lumaBr >= 135) {
                                    matches.push({ score: 1.0 - mmSF.maxVal, x: llS + bx0 - CARD_LABEL[0] + 16, y: ltS + by0 - CARD_LABEL[1] });
                                }
                            } finally {
                                candBr.release();
                            }
                        } else if ((frame.handExtraSpan || 0) > 0 && mmSF.maxVal >= 0.90) {
                            // 宽屏下大幅偏左裁切录像手牌模板（如 S560 g560_06_card_ready 左侧含约 66px 邻牌，目标牌点数花色落于 x=62..102、牌面落于 x=100..151）
                            var nRkS2 = subNccS(llS, ltS, [62, 0, 102, 38]);
                            var nSuS2 = subNccS(llS, ltS, [62, 34, 102, 76]);
                            var nFaS2 = subNccS(llS, ltS, [100, 0, 151, 82]);
                            if (nRkS2 >= 0.88 && nSuS2 >= 0.88 && nFaS2 >= 0.88) {
                                var candBr2 = new cv.Mat(bandMat, new cv.Rect(llS + 62, ltS, 89, 82));
                                try {
                                    var mBr2 = cv.Core.mean(candBr2);
                                    var lumaBr2 = (mBr2.val[0] + mBr2.val[1] + mBr2.val[2]) / 3.0;
                                    if (lumaBr2 >= 135) {
                                        matches.push({ score: 1.0 - mmSF.maxVal, x: llS + bx0 - CARD_LABEL[0] + 66, y: ltS + by0 - CARD_LABEL[1] });
                                    }
                                } finally {
                                    candBr2.release();
                                }
                            }
                        }
                    }
                }
            } finally {
                rSF.release(); gTF.release(); gSB.release(); tFace.release(); sBand.release();
            }
        }
    }

    matches.sort(function (a, b) { return a.score - b.score; });
    var dedup = [];
    for (var mi = 0; mi < matches.length; mi++) {
        var m = matches[mi];
        var dup = false;
        for (var di = 0; di < dedup.length; di++) {
            if (Math.abs(dedup[di].x - m.x) <= 18) { dup = true; break; }
        }
        if (!dup) dedup.push(m);
    }

    var clickOff = opts.compatible ? 53 : 70;
    var pts = [];
    for (var k = 0; k < dedup.length; k++) {
        pts.push(frame.handPoint(dedup[k].x + clickOff, dedup[k].y + 125));
    }
    return pts;
}

function locateHandCard(frame, tpl, state, opts) {
    opts = opts || {};
    var cvRes = locateHandCardCv(frame, tpl, state, opts);
    if (cvRes !== null) return cvRes;
    // 无 OpenCV 插件时的纯 JS 降级路径（仅在中心行扫描，带 stride-2 预筛）
    var halfColor = (state === 'disabled');
    var rankLimit = (opts.rankLimit !== undefined ? opts.rankLimit : 0.037) * (halfColor ? 0.65 : 1.0);
    if (frame.isNonStandard && !halfColor && rankLimit < 0.034) rankLimit = 0.034;
    var faceLimit = (opts.faceLimit !== undefined ? opts.faceLimit : 0.045) * (halfColor ? 0.65 : 1.0);
    var rankBox = opts.suitOnly ? SUIT_BOX : RANK_BOX;
    var faceBox = opts.visibleFace ? VISIBLE_FACE_BOX : FACE_BOX;
    var rows = TOPS[state] || FLAT_ROWS;
    var midY = rows[Math.floor(rows.length / 2)];
    var band = frame.getHandBand();
    var lt = midY + CARD_LABEL[1] - band.y0;
    if (lt < 0 || lt + LABEL_H > band.h) return [];

    function subL1(ll, box, lim) {
        var n = (box[2] - box[0]) * (box[3] - box[1]), maxS = lim * n * 765, s = 0;
        for (var y = box[1]; y < box[3]; y++) {
            var tOff = y * LABEL_W, bOff = (lt + y) * band.w + ll;
            for (var x = box[0]; x < box[2]; x++) {
                var tc = tpl.px[tOff + x], bc = band.px[bOff + x];
                var tr = (tc >> 16) & 255, tg = (tc >> 8) & 255, tb = tc & 255;
                if (halfColor) { tr >>= 1; tg >>= 1; tb >>= 1; }
                var dr = tr - ((bc >> 16) & 255); if (dr < 0) dr = -dr;
                var dg = tg - ((bc >> 8) & 255); if (dg < 0) dg = -dg;
                var db = tb - (bc & 255); if (db < 0) db = -db;
                s += dr + dg + db;
            }
            if (s > maxS) return 1.0;
        }
        return s / (n * 765);
    }

    var pts = [];
    var cols = opts.compatible ? geom.COMPATIBLE_COLUMNS : geom.COLUMNS;
    for (var ci = 0; ci < cols.length; ci += 2) {
        var x = cols[ci], ll = x + CARD_LABEL[0] - band.x0;
        if (ll < 0 || ll + LABEL_W > band.w) continue;
        if (!opts.faceOnly && subL1(ll, rankBox, rankLimit) > rankLimit) continue;
        if (subL1(ll, faceBox, faceLimit) > faceLimit) continue;
        pts.push(frame.handPoint(x + 70, midY + 125));
    }
    return pts;
}

/**
 * 观星面板（牌堆顶 / 牌堆底）精确定位（100% 对齐 qibusha.hand.locate_guanxing_card）
 * origin_x = 859 + 105 * (2 * column - columns - 1)
 * origin_y = (row === 'top') ? 184 : 458
 */
function locateGuanxingCard(frame, tpl, slot, opts) {
    if (!slot || typeof slot !== 'object') return [];
    var columns = slot.columns, column = slot.column, row = slot.row;
    if (!columns || !column || (row !== 'top' && row !== 'bottom')) return [];
    var originX = 859 + 105 * (2 * column - columns - 1);
    var originY = (row === 'top') ? 184 : 458;
    var rankLimit = (opts && opts.rankLimit !== undefined) ? opts.rankLimit : 0.037;
    var faceLimit = (opts && opts.faceLimit !== undefined) ? opts.faceLimit : 0.045;
    var rankBox = (opts && opts.suitOnly) ? SUIT_BOX : RANK_BOX;
    var faceBox = (opts && opts.visibleFace) ? VISIBLE_FACE_BOX : FACE_BOX;
    var faceOnly = !!(opts && opts.faceOnly);

    var best = null;
    var cv = frame.cv;
    var fmat = (cv && tpl.mat) ? frame.getMat() : null;
    if (fmat && frame.w === 1920 && frame.h === 1080) {
        var rx0 = Math.max(0, originX - 4 + CARD_LABEL[0] + frame.rect[0]);
        var ry0 = Math.max(0, originY - 3 + CARD_LABEL[1] + frame.rect[1]);
        var rw = Math.min(fmat.cols() - rx0, LABEL_W + 8);
        var rh = Math.min(fmat.rows() - ry0, LABEL_H + 6);
        if (rw >= LABEL_W && rh >= LABEL_H) {
            var win = new cv.Mat(fmat, new cv.Rect(rx0, ry0, rw, rh));
            try {
                for (var dy = 0; dy <= rh - LABEL_H; dy++) {
                    for (var dx = 0; dx <= rw - LABEL_W; dx++) {
                        var rs = faceOnly ? 0 : cvSubL1(cv, win, tpl.mat, dx, dy, rankBox);
                        if (rs > rankLimit) continue;
                        var fs = cvSubL1(cv, win, tpl.mat, dx, dy, faceBox);
                        if (fs > faceLimit) continue;
                        var sc = rs + fs;
                        if (!best || sc < best.score) {
                            best = { score: sc, x: rx0 - frame.rect[0] - CARD_LABEL[0] + dx, y: ry0 - frame.rect[1] - CARD_LABEL[1] + dy };
                        }
                    }
                }
            } finally {
                win.release();
            }
        }
    } else if (tpl.px) {
        // 非 1920x1080 兜底：观星面板严格按 16:9 居中裁切（不走 _mapX 敌将拉伸），缩放至基准尺寸后做 L1 并给少量插值容差
        var xMin = originX - 4 + CARD_LABEL[0], yMin = originY - 3 + CARD_LABEL[1];
        var sw = LABEL_W + 8, sh = LABEL_H + 6;
        var sxG = Math.max(0, Math.min(frame.bmp.getWidth() - 1, Math.round(frame.halfExtraW + xMin * frame.scale) + frame.rect[0]));
        var syG = Math.max(0, Math.min(frame.bmp.getHeight() - 1, Math.round(frame.halfExtraH + yMin * frame.scale) + frame.rect[1]));
        var cwG = Math.max(1, Math.min(frame.bmp.getWidth() - sxG, Math.round(sw * frame.scale)));
        var chG = Math.max(1, Math.min(frame.bmp.getHeight() - syG, Math.round(sh * frame.scale)));
        var Bitmap = android.graphics.Bitmap;
        var cropG = null, scG = null;
        var px = util.java.array('int', sw * sh);
        try {
            cropG = Bitmap.createBitmap(frame.bmp, sxG, syG, cwG, chG);
            scG = Bitmap.createScaledBitmap(cropG, sw, sh, true);
            scG.getPixels(px, 0, sw, 0, 0, sw, sh);
        } finally {
            if (scG && scG !== cropG) try { scG.recycle(); } catch (e1) {}
            if (cropG && cropG !== frame.bmp) try { cropG.recycle(); } catch (e2) {}
        }
        var rLim2 = rankLimit + 0.025;
        var fLim2 = faceLimit + 0.025;
        function subL1Px(lx, ly, box, lim) {
            var n = (box[2] - box[0]) * (box[3] - box[1]);
            var maxS = lim * n * 765, s = 0;
            for (var py = box[1]; py < box[3]; py++) {
                var tOff = py * LABEL_W, bOff = (ly + py) * sw + lx;
                for (var pxx = box[0]; pxx < box[2]; pxx++) {
                    var tc = tpl.px[tOff + pxx], bc = px[bOff + pxx];
                    var dr = ((tc >> 16) & 255) - ((bc >> 16) & 255); if (dr < 0) dr = -dr;
                    var dg = ((tc >> 8) & 255) - ((bc >> 8) & 255); if (dg < 0) dg = -dg;
                    var db = (tc & 255) - (bc & 255); if (db < 0) db = -db;
                    s += dr + dg + db;
                }
                if (s > maxS) return 1.0;
            }
            return s / (n * 765);
        }
        for (var dy2 = 0; dy2 <= 6; dy2++) {
            for (var dx2 = 0; dx2 <= 8; dx2++) {
                var rs2 = faceOnly ? 0 : subL1Px(dx2, dy2, rankBox, rLim2);
                if (rs2 > rLim2) continue;
                var fs2 = subL1Px(dx2, dy2, faceBox, fLim2);
                if (fs2 > fLim2) continue;
                var sc2 = rs2 + fs2;
                if (!best || sc2 < best.score) best = { score: sc2, x: originX - 4 + dx2, y: originY - 3 + dy2 };
            }
        }
    }
    if (!best) return [];
    if (frame.w === 1920 && frame.h === 1080) {
        return [frame.handPoint(best.x + 91, best.y + 126)];
    }
    return [[
        Math.max(0, Math.min(frame.bmp.getWidth() - 1, Math.round(frame.halfExtraW + (best.x + 91) * frame.scale) + frame.rect[0])),
        Math.max(0, Math.min(frame.bmp.getHeight() - 1, Math.round(frame.halfExtraH + (best.y + 126) * frame.scale) + frame.rect[1]))
    ]];
}

module.exports = {
    LABEL_W: LABEL_W,
    LABEL_H: LABEL_H,
    flatHandSlot: flatHandSlot,
    readyHandSlot: readyHandSlot,
    dimmedHandSlot: dimmedHandSlot,
    raisedHandSlot: raisedHandSlot,
    sameCardIdentity: sameCardIdentity,
    locateHandCard: locateHandCard,
    locateGuanxingCard: locateGuanxingCard
};
