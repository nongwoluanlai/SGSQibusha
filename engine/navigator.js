// -*- coding: utf-8 -*-
// navigator.js —— 一键自动通关全部未完成关卡调度器（列表筛选未通关 -> 进关 -> 自动识别关号 -> 通关 -> 自动下一关）

var loc = require('./locator.js');
var replay = require('./replay.js');
var digits = require('./digits.js');

// 列表 3x3 卡片网格点击中心（1920x1080 基准归一化）
var LIST_CARD_SLOTS = [
    [631 / 1920, 340 / 1080],
    [1121 / 1920, 340 / 1080],
    [1611 / 1920, 340 / 1080],
    [631 / 1920, 625 / 1080],
    [1121 / 1920, 625 / 1080],
    [1611 / 1920, 625 / 1080],
    [631 / 1920, 910 / 1080],
    [1121 / 1920, 910 / 1080],
    [1611 / 1920, 910 / 1080]
];

// 「只显示未通关」复选框区域（对齐 qibusha.game._filter）
var FILTER_BOX = [481 / 1920, 178 / 1080, 507 / 1920, 204 / 1080];
var FILTER_TAP = [494 / 1920, 191 / 1080];
var LIST_SEARCH_INPUT_TAP = [0.680, 0.143];
var LIST_SEARCH_BTN_TAP = [0.873, 0.143];
var ALL_TAB_TAP = [0.096, 0.371];
var START_BTN_REGION = [785 / 1920, 818 / 1080, 1135 / 1920, 932 / 1080];
var START_BTN_TAP = [960 / 1920, 875 / 1080];
// 开局「胜利条件：... / 继续」弹窗（16:9 基准居中，全面屏与 16:9 通用）
var VICTORY_COND_BEIGE_BOX = [0.34, 0.35, 0.66, 0.40];
var VICTORY_COND_BTN_BOX = [0.450, 0.555, 0.548, 0.608];
var VICTORY_COND_BTN_TAP = [0.500, 0.581];
var TOO_MANY_FAILED_MSG = '失败关卡已达上限，已自动停止';

/** 检测开局「胜利条件」弹窗及中央绿色「继续」按钮 */
function hasVictoryConditionContinue(frame) {
    var bp = frame.readRegionPixels(VICTORY_COND_BEIGE_BOX, false);
    var bn = bp.w * bp.h, beige = 0;
    for (var i = 0; i < bn; i++) {
        var c = bp.px[i], r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
        if (r >= 165 && r <= 235 && g >= 150 && g <= 220 && b >= 120 && b <= 190 && (r - b) >= 22) beige++;
    }
    if ((beige / bn) < 0.72) return false;

    var gp = frame.readRegionPixels(VICTORY_COND_BTN_BOX, false);
    var gn = gp.w * gp.h, green = 0;
    for (var j = 0; j < gn; j++) {
        var c2 = gp.px[j], r2 = (c2 >> 16) & 255, g2 = (c2 >> 8) & 255, b2 = c2 & 255;
        if (g2 >= 90 && (g2 - b2) >= 16 && (g2 - r2) >= -6) green++;
    }
    return (green / gn) >= 0.55;
}

// 通关结算页左下角宝箱双槽位：同时出现时上槽=「破局犒赏」(银蓝)、下槽=「惊喜犒赏」(红金)；单独出现时在下槽
var POJU_REWARD_SLOTS = [
    { box: [0.032, 0.600, 0.112, 0.715], tap: [0.070, 0.658], name: 'upper' },
    { box: [0.032, 0.768, 0.112, 0.885], tap: [0.074, 0.832], name: 'lower' }
];

/** 检测通关结算页左下角未领取的「破局犒赏」(银蓝)或「惊喜犒赏」(红金)宝箱，返回点击坐标或 null（已打绿勾则跳过） */
function findPojuRewardChest(frame) {
    for (var s = 0; s < POJU_REWARD_SLOTS.length; s++) {
        var slot = POJU_REWARD_SLOTS[s];
        var p = frame.readRegionPixels(slot.box, false);
        var n = p.w * p.h, coolBlue = 0, greenChk = 0, redGold = 0;
        for (var i = 0; i < n; i++) {
            var c = p.px[i], r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
            if (b >= 110 && (b - r) >= 18 && (b - g) >= -10) coolBlue++;
            if (g >= 130 && (g - r) >= 35 && (g - b) >= 35) greenChk++;
            if (r >= 140 && (r - b) >= 45) redGold++;
        }
        var isPoju = (coolBlue / n) >= 0.08;
        var isSurprise = (redGold / n) >= 0.14;
        if ((isPoju || isSurprise) && (greenChk / n) < 0.012) {
            return slot.tap;
        }
    }
    return null;
}

/** 检测「只显示未通关」是否已勾选（绿色像素占比 >= 0.10，对齐 qibusha.game._filter；列表页整体居中 16:9） */
function isUnfinishedFilterChecked(frame) {
    var p = readCenterRegion16x9(frame, FILTER_BOX);
    var n = p.w * p.h, green = 0;
    for (var i = 0; i < n; i++) {
        var c = p.px[i], r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
        if (g >= 65 && (g - r) >= 4 && (g - b) >= 12) green++;
    }
    return (green / n) >= 0.10;
}

/** 检测详情页底部绿色「开始挑战」按钮是否存在 */
function hasStartChallengeButton(frame) {
    var p = frame.readRegionPixels(START_BTN_REGION, false);
    var n = p.w * p.h, green = 0;
    for (var i = 0; i < n; i++) {
        var c = p.px[i], r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
        if (g >= 80 && (g - r) >= 5 && (g - b) >= 18) green++;
    }
    return (green / n) >= 0.28;
}

/** 将 16:9 归一化点映射到居中 16:9 画布屏幕坐标（用于全面屏下整体居中的列表左侧页签等元素） */
function centerPoint16x9(frame, pt) {
    return [
        Math.max(0, Math.min(frame.w - 1, Math.round(frame.halfExtraW + pt[0] * frame.virtualW))) + frame.rect[0],
        Math.max(0, Math.min(frame.h - 1, Math.round(frame.halfExtraH + pt[1] * frame.virtualH))) + frame.rect[1]
    ];
}

/** 按居中 16:9 画布读取归一化区域像素（16:9 下与 readRegionPixels 完全等价，全面屏下列表页整体居中不受战斗三区锚点影响） */
function readCenterRegion16x9(frame, r) {
    if (frame.layoutMode === '16:9') {
        return frame.readRegionPixels(r, false);
    }
    var x1 = Math.max(0, Math.min(frame.w - 1, Math.floor(frame.halfExtraW + r[0] * frame.virtualW)));
    var y1 = Math.max(0, Math.min(frame.h - 1, Math.floor(frame.halfExtraH + r[1] * frame.virtualH)));
    var x2 = Math.max(x1 + 1, Math.min(frame.w, Math.ceil(frame.halfExtraW + r[2] * frame.virtualW)));
    var y2 = Math.max(y1 + 1, Math.min(frame.h, Math.ceil(frame.halfExtraH + r[3] * frame.virtualH)));
    return frame.readRectPixels(x1, y1, x2 - x1, y2 - y1, false);
}

/** 采集列表卡片区低分辨率 RGB 采样指纹，用于判断下拉翻页后列表是否已触底未移动 */
function sampleListGridFingerprint(frame) {
    var p = readCenterRegion16x9(frame, [0.22, 0.23, 0.90, 0.95]);
    var w = p.w, h = p.h, px = p.px;
    var stepX = Math.max(1, Math.floor(w / 48));
    var stepY = Math.max(1, Math.floor(h / 32));
    var out = [];
    for (var y = 0; y < h; y += stepY) {
        var row = y * w;
        for (var x = 0; x < w; x += stepX) {
            out.push(px[row + x]);
        }
    }
    return out;
}

function listGridDiff(a, b) {
    if (!a || !b || !a.length || a.length !== b.length) return 1.0;
    var sum = 0;
    for (var i = 0; i < a.length; i++) {
        var c1 = a[i], c2 = b[i];
        sum += Math.abs(((c1 >> 16) & 255) - ((c2 >> 16) & 255)) +
               Math.abs(((c1 >> 8) & 255) - ((c2 >> 8) & 255)) +
               Math.abs((c1 & 255) - (c2 & 255));
    }
    return sum / (a.length * 765.0);
}

/** 检测列表卡片槽位是否真的有关卡（而非空背景） */
function hasCardAtSlot(frame, slotIdx) {
    var pt = LIST_CARD_SLOTS[slotIdx];
    var r = [pt[0] - 0.09, Math.max(0.22, pt[1] - 0.11), pt[0] + 0.09, Math.min(0.98, pt[1] + 0.11)];
    var p = readCenterRegion16x9(frame, r);
    var n = p.w * p.h;
    var bright = 0;
    for (var i = 0; i < n; i++) {
        var c = p.px[i];
        var l = (299 * ((c >> 16) & 255) + 587 * ((c >> 8) & 255) + 114 * (c & 255)) / 1000;
        if (l >= 160) bright++;
    }
    // 卡片上必有亮色标题字/武将头像，空背景几乎无亮像素
    return (bright / n) >= 0.012;
}

/** 释放某个关卡专属模板的 OpenCV Mat，防止连刷 570 关内存上涨 */
function releaseStageTemplates(cache, globalKeys) {
    for (var rel in cache) {
        if (globalKeys[rel]) continue;
        var item = cache[rel];
        try { if (item && item.mat) item.mat.release(); } catch (e) {}
        try { if (item && item.halfMat) item.halfMat.release(); } catch (e) {}
        delete cache[rel];
    }
}

function collectGlobalTemplateKeys(globalLocs) {
    var set = {};
    for (var k in globalLocs) {
        var l = globalLocs[k];
        if (!l) continue;
        if (l.template) set[l.template] = true;
        if (l.alternate && l.alternate.template) set[l.alternate.template] = true;
    }
    return set;
}

/** 列表页按精确关号搜索（用于「从第1关开始顺序测试」模式，16:9 与 20:9 全面屏通用） */
function searchStageOnList(dev, screenOf, stageNo, shouldStop) {
    var f = screenOf();
    var inpPt = centerPoint16x9(f, LIST_SEARCH_INPUT_TAP);
    var btnPt = centerPoint16x9(f, LIST_SEARCH_BTN_TAP);
    var fw = f.w, fh = f.h, fScale = f.scale;
    f.recycle();

    dev.tap(inpPt[0], inpPt[1]);
    sleep(650);
    if (shouldStop && shouldStop()) return false;

    var filled = false;
    var okX = Math.max(0, fw - Math.round(164 * fScale));
    var okY = Math.round(fh * 0.080);
    try {
        if (typeof className === 'function') {
            var ed = className('android.widget.EditText').findOne(1500);
            if (ed) {
                ed.setText(String(stageNo));
                filled = true;
                try {
                    var bd = ed.bounds();
                    if (bd && bd.right > 0 && bd.right < fw) {
                        okX = bd.right + Math.round((fw - bd.right) * 0.27);
                        okY = bd.centerY();
                    }
                } catch (eBd) {}
            }
        }
    } catch (eEd) {}

    sleep(250);
    if (shouldStop && shouldStop()) return false;
    // 点击原生输入框右侧「确定」按钮收起输入框
    dev.tap(okX, okY);
    sleep(550);
    if (shouldStop && shouldStop()) return false;
    // 点击游戏内「搜索」按钮
    dev.tap(btnPt[0], btnPt[1]);
    sleep(900);
    return filled;
}

/** 检测并自动修正游戏内设置（+ -> 设置 -> 游戏 -> 操作设置）：确保「自动选择」勾选，且「无牌跳过 / 手牌排序 / 技能自动发动」关闭（16:9 与 20:9 通用） */
function ensureGameAutoSelectSettings(dev, screenOf, shouldStop, onLog, onStatus) {
    function centerPt(f, nx, ny) {
        return [
            Math.max(0, Math.min(f.w - 1, Math.round(f.halfExtraW + nx * f.virtualW))) + f.rect[0],
            Math.max(0, Math.min(f.h - 1, Math.round(f.halfExtraH + ny * f.virtualH))) + f.rect[1]
        ];
    }
    function readCenterBox(f, r) {
        var x1 = Math.max(0, Math.round(f.halfExtraW + r[0] * f.virtualW));
        var y1 = Math.max(0, Math.round(f.halfExtraH + r[1] * f.virtualH));
        var rw = Math.max(1, Math.round((r[2] - r[0]) * f.virtualW));
        var rh = Math.max(1, Math.round((r[3] - r[1]) * f.virtualH));
        return f.readRectPixels(x1, y1, rw, rh, false);
    }
    function isModalOpen(f) {
        var p = readCenterBox(f, [0.30, 0.17, 0.70, 0.21]);
        var n = p.w * p.h, beige = 0;
        for (var i = 0; i < n; i++) {
            var c = p.px[i], r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
            if (r >= 160 && r <= 230 && g >= 140 && g <= 210 && b >= 105 && b <= 175 && (r - b) >= 22) beige++;
        }
        return n > 0 && (beige / n) >= 0.72;
    }
    function isBoxChecked(f, r) {
        var p = readCenterBox(f, r);
        var n = p.w * p.h, white = 0, green = 0;
        for (var i = 0; i < n; i++) {
            var c = p.px[i], rr = (c >> 16) & 255, gg = (c >> 8) & 255, bb = c & 255;
            if (rr > 215 && gg > 215 && bb > 215) white++;
            if (gg > 110 && (gg - rr) > 10 && (gg - bb) > 15) green++;
        }
        return n > 0 && ((white / n) >= 0.015 || (green / n) >= 0.03);
    }

    if (onStatus) onStatus('校验游戏设置', '检查「自动选择」勾选');
    var f0 = screenOf();
    var plusPt = f0.screenPoint([1855 / 1920, 79 / 1080]);
    var setPt = [Math.max(0, Math.round(plusPt[0] - (1855 - 1190) * f0.scale)), Math.round(f0.rect[1] + 96 * f0.scale)];
    var gameTabPt = centerPt(f0, 0.143, 0.292);
    var closePt1 = centerPt(f0, 0.50, 0.06);
    var closePt2 = centerPt(f0, 0.92, 0.50);
    f0.recycle();

    dev.tap(plusPt[0], plusPt[1]);
    sleep(650);
    if (shouldStop && shouldStop()) return { checked: false, changed: [] };
    dev.tap(setPt[0], setPt[1]);
    sleep(700);
    if (shouldStop && shouldStop()) return { checked: false, changed: [] };

    var f1 = screenOf();
    var opened = false;
    try { opened = isModalOpen(f1); } finally { f1.recycle(); }
    if (!opened) {
        if (onLog) onLog('未检测到游戏内设置弹窗，跳过自动设置检查');
        // 顺手收起顶部菜单（若展开）
        dev.tap(plusPt[0], plusPt[1]);
        sleep(300);
        return { checked: false, changed: [] };
    }

    dev.tap(gameTabPt[0], gameTabPt[1]);
    sleep(550);
    if (shouldStop && shouldStop()) return { checked: false, changed: [] };

    var items = [
        { name: '自动选择', box: [0.427, 0.534, 0.450, 0.574], want: true },
        { name: '无牌跳过', box: [0.427, 0.620, 0.450, 0.660], want: false },
        { name: '手牌排序', box: [0.682, 0.534, 0.705, 0.574], want: false },
        { name: '技能自动发动', box: [0.682, 0.620, 0.705, 0.660], want: false }
    ];
    var changed = [];
    var f2 = screenOf();
    var taps = [];
    try {
        for (var k = 0; k < items.length; k++) {
            var it = items[k];
            var cur = isBoxChecked(f2, it.box);
            if (cur !== it.want) {
                taps.push({
                    name: it.name,
                    want: it.want,
                    pt: centerPt(f2, (it.box[0] + it.box[2]) * 0.5, (it.box[1] + it.box[3]) * 0.5)
                });
            }
        }
    } finally {
        f2.recycle();
    }

    for (var ti = 0; ti < taps.length; ti++) {
        dev.tap(taps[ti].pt[0], taps[ti].pt[1]);
        changed.push(taps[ti].name + (taps[ti].want ? '=开' : '=关'));
        sleep(260);
    }

    if (onLog) {
        if (changed.length > 0) {
            onLog('游戏内设置已自动修正：' + changed.join('，'));
        } else {
            onLog('游戏内设置检查正常（自动选择=开，无牌跳过/手牌排序/技能自动发动=关）');
        }
    }

    // 关闭设置弹窗（点弹窗外部空白区）
    dev.tap(closePt1[0], closePt1[1]);
    sleep(450);
    var f3 = screenOf();
    var stillOpen = false;
    try { stillOpen = isModalOpen(f3); } finally { f3.recycle(); }
    if (stillOpen) {
        dev.tap(closePt2[0], closePt2[1]);
        sleep(450);
    }
    return { checked: true, changed: changed };
}

/** 退出当前战斗回到关卡列表 */
function exitBattleToList(dev, screenOf, globalCtx, shouldStop) {
    var f = screenOf();
    var plusPt = f.screenPoint([1855 / 1920, 79 / 1080]);
    // 顶栏「退出游戏」按钮紧随右上角「+」向左展开（与 + 保持固定等比像素间距，兼容 16:9 与 20:9 全面屏）
    var exitPt = [Math.max(0, Math.round(plusPt[0] - (1855 - 937) * f.scale)), Math.round(f.rect[1] + 96 * f.scale)];
    var confirmPt = f.screenPoint([1155 / 1920, 626 / 1080]);
    f.recycle();

    dev.tap(plusPt[0], plusPt[1]);
    sleep(1300);
    if (shouldStop()) return;
    dev.tap(exitPt[0], exitPt[1]);
    sleep(1000);
    if (shouldStop()) return;
    dev.tap(confirmPt[0], confirmPt[1]);
    sleep(1500);
}

/** 战斗内点「+ -> 重新挑战」，并等待「加载中...」结束（battle_plus 再次出现，最多 45s） */
function restartCurrentBattle(dev, screenOf, globalCtx, shouldStop) {
    var f = screenOf();
    var plusPt = f.screenPoint([1852 / 1920, 82 / 1080]);
    var retryPt = [Math.max(0, Math.round(plusPt[0] - (1852 - 1700) * f.scale)), plusPt[1]];
    f.recycle();

    press(Math.round(plusPt[0]), Math.round(plusPt[1]), 70);
    sleep(1000);
    if (shouldStop()) return;
    press(Math.round(retryPt[0]), Math.round(retryPt[1]), 70);
    sleep(2000);
    var deadline = Date.now() + 45000;
    while (!shouldStop() && Date.now() < deadline) {
        var fw = screenOf();
        var ready = false;
        var vcPt = null;
        try {
            if (hasVictoryConditionContinue(fw)) {
                vcPt = fw.screenPoint(VICTORY_COND_BTN_TAP);
            } else {
                var sw = new loc.Screen(fw, globalCtx);
                ready = sw.hit('battle_plus').length > 0;
            }
        } finally {
            fw.recycle();
        }
        if (vcPt) {
            dev.tap(vcPt[0], vcPt[1]);
            sleep(650);
            continue;
        }
        if (ready) {
            sleep(400);
            return;
        }
        sleep(350);
    }
}

/**
 * 一键自动连续通关所有未完成关卡。
 * opts = {
 *   dataStore, dev, gameRect, intervalMs, distBoost,
 *   maxRetries (默认 1), skipOnFail (默认 true),
 *   maxStages (0=不限，测试时可设 2/3),
 *   onStatus(text, detail), onLog(msg), shouldStop()
 * }
 */
function runAllUnfinished(opts) {
    var ds = opts.dataStore;
    var dev = opts.dev;
    var shouldStop = opts.shouldStop || function () { return false; };
    var onStatus = opts.onStatus || function () {};
    var onLog = opts.onLog || function (m) { console.log('[AUTO] ' + m); };
    var maxRetries = opts.maxRetries !== undefined ? opts.maxRetries : 0;
    var skipOnFail = opts.skipOnFail !== undefined ? !!opts.skipOnFail : true;
    var maxTempSkipped = opts.maxTempSkipped !== undefined ? opts.maxTempSkipped : 7;
    var onTempSkip = opts.onTempSkip || null;
    var maxStages = opts.maxStages || 0;
    var maxElapsedMs = opts.maxElapsedMs || 0;
    var failShotDir = opts.failShotDir || null;
    var runStartMs = Date.now();

    var globalLocs = ds.globalLocators();
    var globalTplKeys = collectGlobalTemplateKeys(globalLocs);
    var templateCache = opts.templateCache || {};
    var globalCtx = {
        locators: globalLocs,
        uiDir: ds.uiDir,
        templates: templateCache,
        distBoost: opts.distBoost || 0,
        assumeCountdown: false
    };
    loc.preloadStageTemplates(globalCtx, globalLocs);

    var screenOf = function () { return dev.makeFrame(opts.gameRect); };
    var stats = { cleared: 0, failed: 0, skippedStages: [], clearedStages: [], reports: [] };
    var failedSet = {};
    var permanentSkipSet = {};
    // 默认永久跳过列表为空（104、332 已修复通关）
    var DEFAULT_SKIP_STAGES = [];
    for (var di = 0; di < DEFAULT_SKIP_STAGES.length; di++) {
        failedSet[DEFAULT_SKIP_STAGES[di]] = true;
        permanentSkipSet[DEFAULT_SKIP_STAGES[di]] = true;
    }
    if (Array.isArray(opts.skipStages)) {
        for (var si = 0; si < opts.skipStages.length; si++) {
            failedSet[opts.skipStages[si]] = true;
            permanentSkipSet[opts.skipStages[si]] = true;
        }
    }
    var tempSkippedList = [];
    if (Array.isArray(opts.tempSkippedStages)) {
        for (var ti = 0; ti < opts.tempSkippedStages.length; ti++) {
            var tsNo = opts.tempSkippedStages[ti];
            if (!failedSet[tsNo]) failedSet[tsNo] = true;
            if (!permanentSkipSet[tsNo] && tempSkippedList.indexOf(tsNo) < 0) {
                tempSkippedList.push(tsNo);
            }
        }
    }
    if (maxTempSkipped > 0 && tempSkippedList.length >= maxTempSkipped) {
        onStatus(TOO_MANY_FAILED_MSG, '');
        onLog(TOO_MANY_FAILED_MSG + '（当前已暂跳 ' + tempSkippedList.length + ' 关：' + tempSkippedList.join(',') + '）');
        return { reason: 'too_many_failed', message: TOO_MANY_FAILED_MSG, stats: stats, tempSkippedStages: tempSkippedList };
    }
    var cardSlotCursor = 0;
    var listScrollPages = 0;
    var listTapStreak = 0;
    var pageSkippedStages = [];
    var allSkippedSeen = [];
    var prevPageSkippedSig = '';
    var samePageScrollStreak = 0;
    var unknownTicks = 0;
    var autoClaimReward = opts.autoClaimReward !== undefined ? !!opts.autoClaimReward : true;
    var ensureGameSettings = opts.ensureGameSettings !== undefined ? !!opts.ensureGameSettings : true;
    var gameSettingsChecked = false;
    var onStageDone = opts.onStageDone || null;
    var rewardClaimCount = 0;
    var lastDetailStage = opts.initialStage || null;
    var seqStart = (opts.startFromStage && opts.startFromStage >= 1) ? Math.min(585, Math.floor(opts.startFromStage)) : 0;
    var seqMode = seqStart > 0;
    var seqTarget = seqStart;
    var seqSearchedStage = 0;
    var seqSearchTries = 0;
    function advanceSeqTarget(fromNo) {
        if (fromNo !== undefined) seqTarget = fromNo;
        while (seqTarget <= 585 && failedSet[seqTarget]) seqTarget++;
        seqSearchedStage = 0;
        seqSearchTries = 0;
    }
    if (seqMode) {
        advanceSeqTarget(seqStart);
        onLog('顺序测试模式已开启：从第 ' + seqTarget + ' 关起依次测试至第 585 关（含已通关，自动跳过死关/暂跳关）');
    }

    while (!shouldStop()) {
        if (maxStages > 0 && (stats.cleared + stats.failed) >= maxStages) {
            onLog('达到预设测试上限 ' + maxStages + ' 关，停止');
            break;
        }
        if (maxElapsedMs > 0 && (Date.now() - runStartMs) >= maxElapsedMs) {
            onLog('达到单批时间上限，安全结束本批');
            break;
        }

        var frame = screenOf();
        var frameScale = frame.scale || 1.0;
        var frameRectY = frame.rect ? frame.rect[1] : 0;
        var state = 'unknown';
        var tapTarget = null;
        var detectedStage = null;
        var filterChecked = false;
        var hasCard = false;
        var anyRemainingCard = false;
        var rewardChestTap = null;

        try {
            var sc = new loc.Screen(frame, globalCtx);
            // 0) 开局「胜利条件 / 继续」弹窗（优先点击继续，避免遮挡战斗界面）
            if (hasVictoryConditionContinue(frame)) {
                state = 'victory_cond_continue';
                tapTarget = frame.screenPoint(VICTORY_COND_BTN_TAP);
            }
            // 1) 战斗画面
            else if (sc.hit('battle_plus').length > 0) {
                state = 'battle';
                var rb = digits.readBattleStage(frame, ds.dataDir);
                if (rb) detectedStage = rb.stage;
            }
            // 2) MVP 界面
            else if (sc.hit('mvp').length > 0) {
                state = 'mvp';
                tapTarget = frame.screenPoint([0.5, 0.5]);
            }
            // 3) 胜利/失败结算页（优先领取左下角「破局犒赏」；顺序测试模式始终点「返回」回列表按序进下一关，正常模式点「下一未通关」）
            else if (seqMode && sc.hit('result_back').length > 0) {
                state = 'result_back';
                rewardChestTap = (autoClaimReward && rewardClaimCount < 2) ? findPojuRewardChest(frame) : null;
                var hbq = sc.hit('result_back')[0];
                tapTarget = [hbq.x, hbq.y];
            } else if (seqMode && sc.hit('result_back_center').length > 0) {
                state = 'result_back';
                rewardChestTap = (autoClaimReward && rewardClaimCount < 2) ? findPojuRewardChest(frame) : null;
                var hbcq = sc.hit('result_back_center')[0];
                tapTarget = [hbcq.x, hbcq.y];
            } else if (sc.hit('result_next_unfinished').length > 0) {
                state = 'result_next';
                rewardChestTap = (autoClaimReward && rewardClaimCount < 2) ? findPojuRewardChest(frame) : null;
                var hn = sc.hit('result_next_unfinished')[0];
                tapTarget = [hn.x, hn.y];
            } else if (sc.hit('result_back').length > 0) {
                state = 'result_back';
                rewardChestTap = (autoClaimReward && rewardClaimCount < 2) ? findPojuRewardChest(frame) : null;
                var hb = sc.hit('result_back')[0];
                tapTarget = [hb.x, hb.y];
            } else if (sc.hit('result_back_center').length > 0) {
                state = 'result_back';
                rewardChestTap = (autoClaimReward && rewardClaimCount < 2) ? findPojuRewardChest(frame) : null;
                var hbc = sc.hit('result_back_center')[0];
                tapTarget = [hbc.x, hbc.y];
            } else if (sc.hit('victory').length > 0 || sc.hit('defeat').length > 0) {
                state = 'result_wait';
            }
            // 4) 关卡详情页（「开始挑战」按钮可见）
            else if (hasStartChallengeButton(frame)) {
                state = 'detail';
                var rd = digits.readDetailStage(frame, ds.dataDir);
                if (rd) detectedStage = rd.stage;
                tapTarget = frame.screenPoint(START_BTN_TAP);
            }
            // 5) 关卡列表页（先判已选中「全部」页签，避免与 list_all_tab_inactive 冲突导致反复点「全部」）
            else if (sc.hit('list_all_tab').length === 0 && sc.hit('list_all_tab_inactive').length > 0) {
                state = 'list_switch_all';
                var hAllIn = sc.hit('list_all_tab_inactive')[0];
                // 20:9 全面屏下列表左侧页签整体居中在 16:9 画布内，优先点模板实测中心，兜底用居中 16:9 坐标（避免 screenPoint 按左安全区映射点空）
                tapTarget = hAllIn ? [hAllIn.x, hAllIn.y] : centerPoint16x9(frame, ALL_TAB_TAP);
            } else if (sc.hit('list_all_tab').length > 0 || sc.hit('list_today_tab').length > 0 || (sc.hit('list_search').length > 0 && sc.hit('list_filter_text').length > 0)) {
                state = 'list';
                filterChecked = isUnfinishedFilterChecked(frame);
                if (seqMode) {
                    if (filterChecked) {
                        tapTarget = centerPoint16x9(frame, FILTER_TAP);
                    } else if (seqSearchedStage === seqTarget) {
                        hasCard = hasCardAtSlot(frame, 0);
                        if (hasCard) tapTarget = centerPoint16x9(frame, LIST_CARD_SLOTS[0]);
                    }
                } else {
                    if (!filterChecked) {
                        tapTarget = centerPoint16x9(frame, FILTER_TAP);
                    } else {
                        if (cardSlotCursor >= LIST_CARD_SLOTS.length) {
                            state = 'list_scroll';
                        } else {
                            hasCard = hasCardAtSlot(frame, cardSlotCursor);
                            if (hasCard) {
                                tapTarget = centerPoint16x9(frame, LIST_CARD_SLOTS[cardSlotCursor]);
                            } else {
                                for (var rci = cardSlotCursor + 1; rci < LIST_CARD_SLOTS.length; rci++) {
                                    if (hasCardAtSlot(frame, rci)) { anyRemainingCard = true; break; }
                                }
                            }
                        }
                    }
                }
            }
        } finally {
            frame.recycle();
        }

        if (state === 'victory_cond_continue') {
            unknownTicks = 0;
            onStatus('开局确认', '点击胜利条件「继续」');
            onLog('检测到开局「胜利条件」弹窗，点击「继续」');
            dev.tap(tapTarget[0], tapTarget[1]);
            sleep(750);
            continue;
        }

        if (state === 'mvp') {
            unknownTicks = 0;
            onStatus('结算中', '已通' + stats.cleared + ' 败' + stats.failed);
            dev.tap(tapTarget[0], tapTarget[1]);
            sleep(1100);
            continue;
        }

        if (state === 'result_next') {
            unknownTicks = 0;
            if (rewardChestTap) {
                rewardClaimCount++;
                onStatus('领通关犒赏', '点击左下宝箱#' + rewardClaimCount);
                onLog('结算页检测到左下角未领犒赏宝箱(#' + rewardClaimCount + ')，自动点击领取...');
                var fr1 = screenOf();
                var rp1 = fr1.screenPoint(rewardChestTap);
                var dm1 = fr1.screenPoint([0.5, 0.22]);
                fr1.recycle();
                dev.tap(rp1[0], rp1[1]);
                sleep(1000);
                // 若弹出领奖弹窗遮挡了结算按钮，点上方空白关闭
                var fc1 = screenOf();
                var needDismiss1 = false;
                try {
                    var sc1 = new loc.Screen(fc1, globalCtx);
                    needDismiss1 = (sc1.hit('result_next_unfinished').length === 0 && sc1.hit('result_back').length === 0 && sc1.hit('result_back_center').length === 0);
                } finally { fc1.recycle(); }
                if (needDismiss1) {
                    dev.tap(dm1[0], dm1[1]);
                    sleep(700);
                }
                continue;
            }
            onStatus('进下一关', '已通' + stats.cleared + ' 败' + stats.failed);
            onLog('结算页点击「下一未通关」直连下一关');
            rewardClaimCount = 0;
            dev.tap(tapTarget[0], tapTarget[1]);
            sleep(1500);
            continue;
        }

        if (state === 'result_back') {
            unknownTicks = 0;
            if (rewardChestTap) {
                rewardClaimCount++;
                onStatus('领通关犒赏', '点击左下宝箱#' + rewardClaimCount);
                onLog('结算页检测到左下角未领犒赏宝箱(#' + rewardClaimCount + ')，自动点击领取...');
                var fr2 = screenOf();
                var rp2 = fr2.screenPoint(rewardChestTap);
                var dm2 = fr2.screenPoint([0.5, 0.22]);
                fr2.recycle();
                dev.tap(rp2[0], rp2[1]);
                sleep(1000);
                var fc2 = screenOf();
                var needDismiss2 = false;
                try {
                    var sc2 = new loc.Screen(fc2, globalCtx);
                    needDismiss2 = (sc2.hit('result_next_unfinished').length === 0 && sc2.hit('result_back').length === 0 && sc2.hit('result_back_center').length === 0);
                } finally { fc2.recycle(); }
                if (needDismiss2) {
                    dev.tap(dm2[0], dm2[1]);
                    sleep(700);
                }
                continue;
            }
            onStatus('返回列表', '已通' + stats.cleared + ' 败' + stats.failed);
            rewardClaimCount = 0;
            dev.tap(tapTarget[0], tapTarget[1]);
            sleep(1300);
            continue;
        }

        if (state === 'result_wait') {
            unknownTicks = 0;
            sleep(400);
            continue;
        }

        if (state === 'list_switch_all') {
            unknownTicks = 0;
            onStatus('切全部页', '已通' + stats.cleared + ' 败' + stats.failed);
            dev.tap(tapTarget[0], tapTarget[1]);
            sleep(800);
            continue;
        }

        if (state === 'list_scroll') {
            unknownTicks = 0;
            var curPageSig = pageSkippedStages.join(',');
            if (curPageSig && curPageSig === prevPageSkippedSig) {
                samePageScrollStreak++;
                if (samePageScrollStreak >= 1) {
                    var remSame = allSkippedSeen.length ? allSkippedSeen.slice() : pageSkippedStages.slice();
                    onStatus('已全部完成', '余跳过关(' + remSame.join(',') + ')');
                    onLog('翻页后剩余关卡与上一页一致（' + remSame.join(',') + '），可通关关卡已全部完成！');
                    return { reason: 'only_skipped_left', stats: stats, tempSkippedStages: tempSkippedList, remainingSkipped: remSame };
                }
            } else {
                samePageScrollStreak = 0;
            }
            listScrollPages++;
            if (listScrollPages > 40) {
                var remLim = allSkippedSeen.length ? allSkippedSeen.slice() : pageSkippedStages.slice();
                onStatus('已全部完成', '余跳过关');
                onLog('列表翻页已达上限，剩余均为已跳过关卡，结束本轮');
                return { reason: 'only_skipped_left', stats: stats, tempSkippedStages: tempSkippedList, remainingSkipped: remLim };
            }
            onStatus('列表下翻', '第' + listScrollPages + '页');
            onLog('本页 9 关均已跳过，向下慢滑加载更多关卡...');
            var fs = screenOf();
            var p1 = centerPoint16x9(fs, [1120 / 1920, 860 / 1080]);
            var p2 = centerPoint16x9(fs, [1120 / 1920, 360 / 1080]);
            var beforeGridFp = null;
            try { beforeGridFp = sampleListGridFingerprint(fs); } catch (eFp1) {}
            fs.recycle();
            dev.drag(p1[0], p1[1], p2[0], p2[1], 850);
            sleep(1100);
            var reachedBottom = false;
            if (beforeGridFp) {
                var fsAfter = screenOf();
                try {
                    var afterGridFp = sampleListGridFingerprint(fsAfter);
                    if (listGridDiff(beforeGridFp, afterGridFp) < 0.018) {
                        reachedBottom = true;
                    }
                } catch (eFp2) {} finally {
                    fsAfter.recycle();
                }
            }
            if (reachedBottom) {
                var remBot = allSkippedSeen.length ? allSkippedSeen.slice() : pageSkippedStages.slice();
                onStatus('已全部完成', remBot.length ? ('余跳过关(' + remBot.join(',') + ')') : '余跳过关');
                onLog('列表已滑到底部且无新关卡，剩余均为已跳过关卡（' + remBot.join(',') + '），可通关关卡已全部完成！');
                return { reason: 'only_skipped_left', stats: stats, tempSkippedStages: tempSkippedList, remainingSkipped: remBot };
            }
            prevPageSkippedSig = curPageSig;
            pageSkippedStages = [];
            cardSlotCursor = 0;
            continue;
        }

        if (state === 'list') {
            unknownTicks = 0;
            if (seqMode) {
                if (seqTarget > 585) {
                    onStatus('顺序测试完成', '已通' + stats.cleared + ' 败' + stats.failed);
                    onLog('已顺序测试至第 585 关，本轮结束！');
                    return { reason: 'all_cleared', stats: stats, tempSkippedStages: tempSkippedList };
                }
                if (filterChecked) {
                    onStatus('显示全部关', '取消勾选只显示未通关');
                    onLog('顺序测试模式：取消勾选「只显示未通关」');
                    dev.tap(tapTarget[0], tapTarget[1]);
                    sleep(900);
                    continue;
                }
                if (seqSearchedStage !== seqTarget) {
                    seqSearchTries++;
                    onStatus('搜索第' + seqTarget + '关', '通' + stats.cleared + ' 败' + stats.failed);
                    onLog('顺序测试模式：搜索定位第 ' + seqTarget + ' 关' + (seqSearchTries > 1 ? ('（重试#' + seqSearchTries + '）') : ''));
                    searchStageOnList(dev, screenOf, seqTarget, shouldStop);
                    seqSearchedStage = seqTarget;
                    continue;
                }
                if (!hasCard) {
                    if (seqSearchTries >= 3) {
                        onLog('第 ' + seqTarget + ' 关搜索无结果，跳过至下一关');
                        advanceSeqTarget(seqTarget + 1);
                    } else {
                        seqSearchedStage = 0;
                    }
                    sleep(300);
                    continue;
                }
                onStatus('进入第' + seqTarget + '关', '通' + stats.cleared + ' 败' + stats.failed);
                dev.tap(tapTarget[0], tapTarget[1]);
                sleep(900);
                continue;
            }
            if (!filterChecked) {
                onStatus('筛选未通', '勾选只显示未通关');
                onLog('勾选「只显示未通关」');
                dev.tap(tapTarget[0], tapTarget[1]);
                sleep(900);
                continue;
            }
            if (!hasCard) {
                // 当前槽位及后续所有槽位均无卡片时，二次确认后直接收工（不再无效翻页循环）
                if (!anyRemainingCard) {
                    sleep(350);
                    var fChk = screenOf();
                    var anyCardConfirm = false;
                    try {
                        for (var ci = cardSlotCursor; ci < LIST_CARD_SLOTS.length; ci++) {
                            if (hasCardAtSlot(fChk, ci)) { anyCardConfirm = true; break; }
                        }
                    } finally {
                        fChk.recycle();
                    }
                    if (!anyCardConfirm) {
                        if (cardSlotCursor === 0 && listScrollPages === 0 && allSkippedSeen.length === 0) {
                            onStatus('全部完成', '已通' + stats.cleared + '关');
                            onLog('未通关列表为空，全部关卡已通关！');
                            return { reason: 'all_cleared', stats: stats, tempSkippedStages: tempSkippedList };
                        }
                        var remList = allSkippedSeen.length ? allSkippedSeen.slice() : pageSkippedStages.slice();
                        onStatus('已全部完成', remList.length ? ('余跳过关(' + remList.join(',') + ')') : ('已通' + stats.cleared + '关'));
                        onLog('未通关列表剩余卡片已全部检查完毕，仅剩已跳过关卡（' + remList.join(',') + '），其余可通关关卡已全部完成！');
                        return { reason: 'only_skipped_left', stats: stats, tempSkippedStages: tempSkippedList, remainingSkipped: remList };
                    }
                }
                cardSlotCursor++;
                listTapStreak = 0;
                sleep(150);
                continue;
            }
            listTapStreak++;
            var tapY = tapTarget[1];
            if (listTapStreak >= 2) {
                // 滚动后卡片可能整体上下偏移，按屏幕缩放比例在 +75 / +140 / -60 间试探命中真正卡片
                var dyList = [0, Math.round(75 * frameScale), Math.round(140 * frameScale), Math.round(-60 * frameScale)];
                var minTapY = frameRectY + Math.round(240 * frameScale);
                var maxTapY = frameRectY + Math.round(1020 * frameScale);
                tapY = Math.max(minTapY, Math.min(maxTapY, tapTarget[1] + dyList[(listTapStreak - 1) % dyList.length]));
                if (listTapStreak > 4) {
                    cardSlotCursor++;
                    listTapStreak = 0;
                }
            }
            onStatus('进入关卡', '打开第' + (cardSlotCursor + 1) + '张卡');
            dev.tap(tapTarget[0], tapY);
            sleep(900);
            continue;
        }

        if (state === 'detail') {
            listTapStreak = 0;
            unknownTicks = 0;
            if (seqMode && detectedStage && detectedStage !== seqTarget && seqSearchTries < 3) {
                onLog('顺序测试期望第 ' + seqTarget + ' 关，实际打开第 ' + detectedStage + ' 关，返回重新搜索');
                var fbs = screenOf();
                var backPts = fbs.screenPoint([1855 / 1920, 79 / 1080]);
                fbs.recycle();
                dev.tap(backPts[0], backPts[1]);
                seqSearchedStage = 0;
                sleep(900);
                continue;
            }
            if (seqMode && detectedStage && detectedStage !== seqTarget && seqSearchTries >= 3) {
                onLog('详情页连续 3 次读号为 ' + detectedStage + '（期望 ' + seqTarget + '），以目标关号 ' + seqTarget + ' 继续进入');
                detectedStage = seqTarget;
            }
            if (detectedStage && failedSet[detectedStage]) {
                // 本轮已失败跳过该关：记录并直接返回列表换下一张卡
                if (pageSkippedStages.indexOf(detectedStage) < 0) pageSkippedStages.push(detectedStage);
                if (allSkippedSeen.indexOf(detectedStage) < 0) allSkippedSeen.push(detectedStage);
                onLog('第 ' + detectedStage + ' 关本轮已标记跳过，尝试下一张卡片');
                var fb = screenOf();
                var backPt = fb.screenPoint([1855 / 1920, 79 / 1080]);
                fb.recycle();
                dev.tap(backPt[0], backPt[1]);
                cardSlotCursor++;
                sleep(900);
                continue;
            }
            onStatus('开始挑战', detectedStage ? ('第' + detectedStage + '关') : '进入战斗');
            onLog('详情页点击「开始挑战」' + (detectedStage ? ('（第 ' + detectedStage + ' 关）') : ''));
            lastDetailStage = detectedStage || null;
            dev.tap(tapTarget[0], tapTarget[1]);
            sleep(1000);
            continue;
        }

        if (state === 'battle') {
            unknownTicks = 0;
            rewardClaimCount = 0;
            if (ensureGameSettings && !gameSettingsChecked) {
                gameSettingsChecked = true;
                var gsRes = ensureGameAutoSelectSettings(dev, screenOf, shouldStop, onLog, onStatus);
                // 若刚刚修改了游戏内设置（如新勾选了「自动选择」），重开本关使设置从首步干净生效且重置倒计时
                if (gsRes && gsRes.changed && gsRes.changed.length > 0 && !shouldStop()) {
                    onLog('已修正游戏内设置，重新挑战本关以使设置立即生效...');
                    restartCurrentBattle(dev, screenOf, globalCtx, shouldStop);
                }
            }
            // 优先使用详情页读到的准确关号（不受战斗顶部滚动公告遮挡影响！）
            if (lastDetailStage) {
                detectedStage = lastDetailStage;
                lastDetailStage = null;
            }
            // 若首次没读出关号（开场黑屏/动画），最多再试 20 次
            if (!detectedStage) {
                for (var rr = 0; rr < 20 && !shouldStop(); rr++) {
                    sleep(200);
                    var fTry = screenOf();
                    try {
                        var rb2 = digits.readBattleStage(fTry, ds.dataDir);
                        if (rb2) { detectedStage = rb2.stage; break; }
                    } finally {
                        fTry.recycle();
                    }
                }
            }
            if (!detectedStage) {
                onLog('无法识别当前战斗关卡序号，稍候重试');
                sleep(500);
                continue;
            }

            // 执行该关（含自动重试）
            var stage = ds.loadStage(detectedStage);
            var locators = ds.mergeLocators(stage);
            var stageCtx = {
                locators: locators,
                uiDir: ds.uiDir,
                templates: templateCache,
                distBoost: opts.distBoost || 0,
                assumeCountdown: false
            };

            var passed = false;
            var lastErr = null;
            var rngRetries = 0;
            var maxRngRetries = (stage && stage.max_attempts && stage.max_attempts > 6) ? stage.max_attempts : 6;
            for (var attempt = 0; attempt <= maxRetries && !shouldStop(); attempt++) {
                if (attempt > 0 || rngRetries > 0) {
                    onLog('第 ' + detectedStage + ' 关第 ' + (attempt + rngRetries) + ' 次重打...');
                    onStatus('重打#' + detectedStage, '尝试 ' + (attempt + rngRetries + 1));
                    restartCurrentBattle(dev, screenOf, globalCtx, shouldStop);
                }
                onStatus('#' + detectedStage + ' 准备', (stage.title || '').substring(0, 6));
                onLog('开始执行第 ' + detectedStage + ' 关「' + (stage.title || '') + '」（' + stage.actions.length + ' 步）');
                try {
                    var summary = replay.runStage({
                        stage: stage,
                        locators: locators,
                        ctx: stageCtx,
                        screenOf: screenOf,
                        device: { click: dev.tap, swipe: dev.drag },
                        intervalMs: opts.intervalMs !== undefined ? opts.intervalMs : 40,
                        maxTimeoutSec: opts.maxTimeoutSec || 0,
                        dryRun: false,
                        waitFinalResult: true,
                        shouldStop: shouldStop,
                        onEvent: function (ev) {
                            if (ev.type === 'tap' || ev.type === 'ready') {
                                var msStr = ev.avgEvalMs !== undefined ? ev.avgEvalMs.toFixed(0) + 'ms' : '';
                                onStatus('#' + detectedStage + ' ' + (ev.index + 1) + '/' + stage.actions.length,
                                    msStr + ' | 通' + stats.cleared);
                            } else if (ev.type === 'skipped') {
                                onStatus('#' + detectedStage + ' ' + (ev.index + 1) + '/' + stage.actions.length + '跳',
                                    '通' + stats.cleared);
                            }
                        }
                    });
                    if (summary.outcome === 'defeat') {
                        lastErr = '战斗失败(defeat)';
                        onLog('第 ' + detectedStage + ' 关战败');
                    } else {
                        passed = true;
                        stats.cleared++;
                        stats.clearedStages.push(detectedStage);
                        stats.reports.push({
                            stage: detectedStage, title: stage.title, outcome: summary.outcome,
                            totalMs: summary.totalMs, capAvg: summary.captureMs.avg,
                            evalAvg: summary.evalMs.avg, p95: summary.evalMs.p95,
                            actions: summary.totalActions
                        });
                        if (onStageDone) {
                            try {
                                onStageDone({
                                    stage: detectedStage, title: stage.title || '', ok: true,
                                    outcome: summary.outcome, totalMs: summary.totalMs,
                                    evalAvg: summary.evalMs.avg, actions: summary.totalActions
                                });
                            } catch (eDone1) {}
                        }
                        cardSlotCursor = 0; // 通关后列表自动前移，重回首张卡
                        listScrollPages = 0;
                        pageSkippedStages = [];
                        prevPageSkippedSig = '';
                        samePageScrollStreak = 0;
                        if (seqMode) advanceSeqTarget(Math.max(seqTarget + 1, detectedStage + 1));
                        onLog('第 ' + detectedStage + ' 关通关(' + summary.outcome + ')! 用时 ' +
                            (summary.totalMs / 1000).toFixed(1) + 's, 识别均耗 ' + summary.evalMs.avg + 'ms');
                        if (summary.outcome === 'actions_done') {
                            // 动作全部打完后可能仍在播双连/癫狂屠戮/阵亡动画（battle_plus 尚未消失），先等结算页出现，避免误重入本关！
                            var waitEnd = Date.now() + 18000;
                            while (!shouldStop() && Date.now() < waitEnd) {
                                sleep(450);
                                var fw = screenOf();
                                try {
                                    var sw = new loc.Screen(fw, globalCtx);
                                    if (sw.hit('mvp').length > 0 || sw.hit('result_next_unfinished').length > 0 ||
                                        sw.hit('result_back').length > 0 || sw.hit('result_back_center').length > 0 ||
                                        sw.hit('victory').length > 0 || sw.hit('defeat').length > 0 ||
                                        sw.hit('battle_plus').length === 0) {
                                        break;
                                    }
                                } finally {
                                    fw.recycle();
                                }
                            }
                        }
                        break;
                    }
                } catch (e) {
                    if (String(e.message || e).indexOf('用户停止') >= 0) throw e;
                    lastErr = String(e.message || e);
                    onLog('第 ' + detectedStage + ' 关异常: ' + lastErr);
                    if (lastErr.indexOf('retry_if') >= 0 && rngRetries < maxRngRetries) {
                        rngRetries++;
                        attempt--;
                    }
                }
            }

            // 每关结束后释放本关专属模板 OpenCV Mat，保持内存恒定
            releaseStageTemplates(templateCache, globalTplKeys);

            if (!passed && !shouldStop()) {
                stats.failed++;
                stats.skippedStages.push({ stage: detectedStage, title: stage.title || '', error: lastErr });
                if (onStageDone) {
                    try {
                        onStageDone({
                            stage: detectedStage, title: stage.title || '', ok: false,
                            outcome: 'failed', error: lastErr
                        });
                    } catch (eDone2) {}
                }
                failedSet[detectedStage] = true;
                if (!permanentSkipSet[detectedStage] && tempSkippedList.indexOf(detectedStage) < 0) {
                    tempSkippedList.push(detectedStage);
                    if (onTempSkip) {
                        try { onTempSkip(detectedStage, tempSkippedList.slice()); } catch (eCb) {}
                    }
                }
                if (failShotDir) {
                    try {
                        files.ensureDir(failShotDir + '/');
                        var fShot = dev.captureScreen();
                        images.save(fShot, failShotDir + '/fail_' + detectedStage + '.png');
                        fShot.recycle();
                    } catch (eShot) {}
                }
                if (maxTempSkipped > 0 && tempSkippedList.length >= maxTempSkipped) {
                    onLog(TOO_MANY_FAILED_MSG + '（累计暂跳 ' + tempSkippedList.length + ' 关：' + tempSkippedList.join(',') + '）');
                    onStatus(TOO_MANY_FAILED_MSG, '');
                    exitBattleToList(dev, screenOf, globalCtx, shouldStop);
                    return { reason: 'too_many_failed', message: TOO_MANY_FAILED_MSG, stats: stats, tempSkippedStages: tempSkippedList };
                }
                if (!skipOnFail) {
                    return { reason: 'failed_stop:' + detectedStage + ':' + lastErr, stats: stats, tempSkippedStages: tempSkippedList };
                }
                if (seqMode) advanceSeqTarget(Math.max(seqTarget + 1, detectedStage + 1));
                onLog('第 ' + detectedStage + ' 关失败，已记入失败暂时跳过列表（当前 ' + tempSkippedList.length + '/' + maxTempSkipped + ' 关）并跳过此关');
                exitBattleToList(dev, screenOf, globalCtx, shouldStop);
            }
            continue;
        }

        // 未知画面（切场动画或弹窗/顶部菜单未收起）
        unknownTicks++;
        if (unknownTicks % 5 === 0) {
            onStatus('等待画面', '请停在七步杀列表或战斗内');
        }
        if (unknownTicks === 28) {
            onLog('连续未知画面，尝试点击「退出游戏 -> 确定」自动恢复...');
            var fu = screenOf();
            var uExit = fu.screenPoint([937 / 1920, 96 / 1080]);
            var uConf = fu.screenPoint([1155 / 1920, 626 / 1080]);
            fu.recycle();
            dev.tap(uExit[0], uExit[1]);
            sleep(900);
            dev.tap(uConf[0], uConf[1]);
            sleep(1200);
        } else if (unknownTicks === 45 || unknownTicks === 65) {
            onLog('连续未知画面，尝试点右上角返回按钮恢复...');
            var fb2 = screenOf();
            var uBack = fb2.screenPoint([1855 / 1920, 79 / 1080]);
            fb2.recycle();
            dev.tap(uBack[0], uBack[1]);
            sleep(1200);
        }
        sleep(300);
    }

    return { reason: shouldStop() ? 'stopped' : 'done', stats: stats };
}

module.exports = {
    runAllUnfinished: runAllUnfinished,
    isUnfinishedFilterChecked: isUnfinishedFilterChecked,
    hasStartChallengeButton: hasStartChallengeButton,
    hasVictoryConditionContinue: hasVictoryConditionContinue,
    findPojuRewardChest: findPojuRewardChest,
    ensureGameAutoSelectSettings: ensureGameAutoSelectSettings,
    TOO_MANY_FAILED_MSG: TOO_MANY_FAILED_MSG
};
