// -*- coding: utf-8 -*-
// geometry.js —— 手牌槽位几何（1920x1080 基准像素，100% 对齐 qibusha.hand 8.42/8.5）

var BASE_W = 1920;
var BASE_H = 1080;
var HAND_SLOT_Y = 945;
var HAND_SPANS = {
    standard: 1030,
    compact: 960,
    span_912: 912,
    narrow: 884
};
var MAX_HAND_CARDS = 20;
var MAX_STRIDE = 188.7;

function handStride(count, layout, extraSpan) {
    layout = layout || 'standard';
    if (!HAND_SPANS.hasOwnProperty(layout)) throw new Error('未知手牌布局: ' + layout);
    if (!(count >= 1 && count <= MAX_HAND_CARDS)) throw new Error('手牌数超出范围: ' + count);
    // 20:9 全面屏实测：左右安全区间净增宽 extraSpan 直接 1:1 叠加到全部手牌布局（standard/compact/span_912/narrow），
    // S360 10张 narrow 实测槽2左边界 387px，884+480=1364 理论 387.5px（误差 0.4px！）
    var span = (extraSpan > 0)
        ? (HAND_SPANS[layout] + extraSpan)
        : HAND_SPANS[layout];
    return Math.min(MAX_STRIDE, span / Math.max(count - 1, 1));
}

function handSlotPoints(count, layout, extraSpan) {
    var stride = handStride(count, layout, extraSpan);
    var offset = Math.min(70, stride / 2);
    var pts = [];
    for (var i = 0; i < count; i++) {
        pts.push([Math.round(139 + i * stride + offset), HAND_SLOT_Y]);
    }
    return pts;
}

function handSlotPoint(count, slot, layout, extraSpan) {
    var pts = handSlotPoints(count, layout, extraSpan);
    if (typeof slot !== 'number' || slot < 1 || slot > count) {
        throw new Error('手牌槽位超出范围: ' + slot + '/' + count);
    }
    return pts[slot - 1];
}

function handSlotOrigin(count, slot, layout, extraSpan) {
    return Math.round(139 + (slot - 1) * handStride(count, layout, extraSpan));
}

function raisedHandOrigin(count, slot, layout, groupStart, extraSpan) {
    groupStart = groupStart || 1;
    var origin = handSlotOrigin(count, slot, layout, extraSpan);
    if (slot <= groupStart) return origin;
    return Math.round(origin + handStride(2, layout, extraSpan) - handStride(count, layout, extraSpan));
}

function norm(px, py) {
    return [px / BASE_W, py / BASE_H];
}

function buildHandColumns(span) {
    var set = {};
    // 手游端 1~2 张手牌首槽原点可左移至 132px（桌面为 139px）
    for (var s1 = 130; s1 <= 142; s1++) set[s1] = true;
    for (var count = 2; count <= MAX_HAND_CARDS; count++) {
        var step = Math.min(MAX_STRIDE, span / (count - 1));
        for (var i = 0; i < count; i++) {
            var x = Math.round(139 + i * step);
            for (var dx = -2; dx <= 2; dx++) {
                set[x + dx] = true;
            }
        }
    }
    var arr = [];
    for (var k in set) arr.push(parseInt(k, 10));
    arr.sort(function (a, b) { return a - b; });
    return arr;
}

var COLUMNS = buildHandColumns(HAND_SPANS.standard);
var COMPATIBLE_COLUMNS = (function () {
    var set = {};
    var i;
    for (i = 0; i < COLUMNS.length; i++) set[COLUMNS[i]] = true;
    var comp = buildHandColumns(HAND_SPANS.compact);
    for (i = 0; i < comp.length; i++) set[comp[i]] = true;
    var arr = [];
    for (var k in set) arr.push(parseInt(k, 10));
    arr.sort(function (a, b) { return a - b; });
    return arr;
})();

module.exports = {
    BASE_W: BASE_W,
    BASE_H: BASE_H,
    HAND_SLOT_Y: HAND_SLOT_Y,
    HAND_SPANS: HAND_SPANS,
    MAX_HAND_CARDS: MAX_HAND_CARDS,
    handStride: handStride,
    handSlotPoints: handSlotPoints,
    handSlotPoint: handSlotPoint,
    handSlotOrigin: handSlotOrigin,
    raisedHandOrigin: raisedHandOrigin,
    norm: norm,
    COLUMNS: COLUMNS,
    COMPATIBLE_COLUMNS: COMPATIBLE_COLUMNS
};
