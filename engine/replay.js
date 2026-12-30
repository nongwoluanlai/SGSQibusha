// -*- coding: utf-8 -*-
// replay.js —— 高性能回放状态机 + 全链路耗时剖析（100% 对齐 qibusha.replay 8.5）

var geom = require('./geometry.js');
var loc = require('./locator.js');

function ScreenTimeout(message, failed, debug) {
    this.name = 'ScreenTimeout';
    this.message = message;
    this.failed = failed || [];
    this.debug = debug || {};
}
ScreenTimeout.prototype = new Error();

function groups(v) {
    if (!v || v.length === 0) return [];
    if (typeof v[0] === 'string') return [v];
    return v;
}

function nowMs() {
    return Date.now();
}

/**
 * 单帧求值（对齐 qibusha.replay.evaluate 8.5）
 * 返回：
 *   { kind: 'ended', outcome: 'mvp'|'victory'|'defeat'|'result_back' }
 * | { kind: 'wait', failed: [...] }
 * | { kind: 'skip' }
 * | { kind: 'retry' }
 * | { kind: 'ready', input: {...}|null }
 */
function evaluate(screen, a, locators, watchResult) {
    var failed = [];
    var hit = function (n) { return screen.hit(n).length > 0; };

    // 1) 总闸优化：先查极轻量的 battle_plus（仅 90x68，<1ms）！
    //    只有 battle_plus 未命中时才去查 mvp/victory/defeat/result_back，避免每帧白白扫描 5 张大结算模板（提速 10x）！
    if (locators['battle_plus'] && !hit('battle_plus')) {
        if (watchResult) {
            if (locators['defeat'] && hit('defeat')) return { kind: 'ended', outcome: 'defeat' };
            if (locators['mvp'] && hit('mvp')) return { kind: 'ended', outcome: 'mvp' };
            if (locators['victory'] && hit('victory')) return { kind: 'ended', outcome: 'victory' };
            if (locators['result_back'] && hit('result_back')) return { kind: 'ended', outcome: 'result_back' };
            if (locators['result_back_center'] && hit('result_back_center')) return { kind: 'ended', outcome: 'result_back' };
        }
        failed.push('battle_plus');
        return { kind: 'wait', failed: failed };
    }

    var skipGroups = groups(a.skip_if);
    var anyGroupHit = function (gs) {
        for (var i = 0; i < gs.length; i++) {
            var all = true;
            for (var j = 0; j < gs[i].length; j++) {
                if (!hit(gs[i][j])) { all = false; break; }
            }
            if (all) return true;
        }
        return false;
    };

    // 2) prefer_skip 快速跳过（若配置 skip_if_not 且其中任意定位器命中，则禁止跳过，如 S380 5牌态含♦6杀时不得按4牌变体跳过）
    var skipNotBlocked = Array.isArray(a.skip_if_not) && a.skip_if_not.some(function (nm) { return hit(nm); });
    if (a.prefer_skip && !skipNotBlocked && skipGroups.length && anyGroupHit(skipGroups)) {
        return { kind: 'skip' };
    }

    // 3) unless 必须全部未命中
    var unlessList = a.unless || [];
    for (var ui = 0; ui < unlessList.length; ui++) {
        if (hit(unlessList[ui])) failed.push('unless:' + unlessList[ui]);
    }
    if (failed.length) return { kind: 'wait', failed: failed };

    // 4) expect / expect_any：对齐 qibusha.replay.py L1929
    //    groups = [action.expect] + _guard_variants(action.expect_any)，任一组全中即就绪！
    //    注：auxiliary 不作为通用强制条件（原版仅在 judgment 读秒里核对 _judged_）
    var guardGroups = [];
    var baseExpect = (a.expect || []).slice();
    if (typeof a.control === 'string' && baseExpect.indexOf(a.control) < 0) baseExpect.push(a.control);
    guardGroups.push(baseExpect);
    var extraGroups = groups(a.expect_any);
    for (var eg = 0; eg < extraGroups.length; eg++) {
        guardGroups.push(extraGroups[eg]);
    }

    var matchedGroup = null;
    var firstGroupMissing = [];
    for (var gi = 0; gi < guardGroups.length; gi++) {
        var grp = guardGroups[gi];
        var miss = [];
        for (var ei = 0; ei < grp.length; ei++) {
            if (!hit(grp[ei])) miss.push(grp[ei]);
        }
        if (miss.length === 0) {
            matchedGroup = grp;
            break;
        }
        if (gi === 0) firstGroupMissing = miss;
    }

    if (!matchedGroup) {
        for (var fi = 0; fi < firstGroupMissing.length; fi++) failed.push(firstGroupMissing[fi]);
        if (extraGroups.length) failed.push('expect_any(' + extraGroups.length + ')');
        if (!a.prefer_skip && !skipNotBlocked && skipGroups.length && anyGroupHit(skipGroups)) {
            return { kind: 'skip' };
        }
        var retryGroupsMiss = groups(a.retry_if);
        if (retryGroupsMiss.length && anyGroupHit(retryGroupsMiss)) {
            return { kind: 'retry' };
        }
        return { kind: 'wait', failed: failed };
    }

    // 7) retry_if 仅在 expect 未命中时生效（已在上方 !matchedGroup 分支处理），
    //    expect 已命中说明目标牌/状态已就绪，绝不能再被 retry_if 误杀（如第 451 关第 8 步）

    // 辅助：若选牌面板、武将位或旧版 200px 手牌定位器发生明显平移，将落在原区域内的固定归一化坐标同步平移
    function applyMatchedShift(normPt, pxPt) {
        if (!matchedGroup || !matchedGroup.length) return pxPt;
        var isNS = !!(screen.frame && screen.frame.isNonStandard);
        for (var si = 0; si < matchedGroup.length; si++) {
            var sh = screen.hit(matchedGroup[si]);
            if (sh.length && sh[0].shiftDx && Math.abs(sh[0].shiftDx) >= 20 && sh[0].origRegion) {
                var rg = sh[0].origRegion;
                var yBotPad = isNS ? ((rg[1] >= 0.08) ? 0.16 : 0.04) : ((rg[1] >= 0.72) ? 0.16 : 0.02);
                if (normPt[0] >= rg[0] - 0.025 && normPt[0] <= rg[2] + 0.025 &&
                    normPt[1] >= rg[1] - 0.025 && normPt[1] <= rg[3] + yBotPad) {
                    if (isNS) {
                        // 非 16:9 下以匹配定位器的原始框为同源基准再叠加上 OpenCV 实测位移，避免 region 与 tap 跨锚区被二次偏移（如第3关第7张手牌/界马超）
                        var origRegPx = screen.frame.box(rg);
                        var baseX = origRegPx[0] + screen.frame.rect[0] + Math.round((normPt[0] - rg[0]) * screen.frame.virtualW);
                        var baseY = origRegPx[1] + screen.frame.rect[1] + Math.round((normPt[1] - rg[1]) * screen.frame.virtualH);
                        return [
                            Math.max(0, Math.min(screen.frame.w - 1, baseX + sh[0].shiftDx)),
                            Math.max(0, Math.min(screen.frame.h - 1, baseY + (sh[0].shiftDy || 0)))
                        ];
                    }
                    return [pxPt[0] + sh[0].shiftDx, pxPt[1] + (sh[0].shiftDy || 0)];
                }
            }
        }
        return pxPt;
    }

    // 8) 计算输入点（swipe.start / swipe.end 支持归一化坐标 [x, y] 或定位器名称字符串）
    if (a.swipe) {
        var isCenteredModalSwipe = false;
        if (screen.frame && screen.frame.isNonStandard && matchedGroup && matchedGroup.length) {
            for (var gm = 0; gm < matchedGroup.length; gm++) {
                var gName = matchedGroup[gm];
                var gDef = locators[gName];
                if (gName === 'guide_stars_order_countdown' || gName.indexOf('xunxun') >= 0 || gName.indexOf('zuilun') >= 0 || gName.indexOf('wuling') >= 0 ||
                    (gDef && (gDef.guanxing_slot || gDef.countdown_layout === 'deck_reorder' || gDef.countdown_layout === 'wuling'))) {
                    isCenteredModalSwipe = true;
                    break;
                }
            }
        }
        function resolvePt(spec, tag, allowShift) {
            if (typeof spec === 'string') {
                var sh = screen.hit(spec);
                if (!sh.length) return { err: tag + ':' + spec };
                return { pt: [sh[0].x, sh[0].y] };
            }
            if (Array.isArray(spec) && spec.length >= 2) {
                if (isCenteredModalSwipe) {
                    var f = screen.frame;
                    return {
                        pt: [
                            Math.max(0, Math.min(f.w - 1, Math.round(f.halfExtraW + spec[0] * f.virtualW))) + f.rect[0],
                            Math.max(0, Math.min(f.h - 1, Math.round(f.halfExtraH + spec[1] * f.virtualH))) + f.rect[1]
                        ]
                    };
                }
                var pt = screen.frame.screenPoint(spec);
                if (allowShift) pt = applyMatchedShift(spec, pt);
                return { pt: pt };
            }
            return { err: tag + ':invalid' };
        }
        var rs = resolvePt(a.swipe.start, 'swipe_start', true);
        // 20:9 全面屏下，手牌拖拽动作若附带 fixed_hand_slot / hand_slot / 7+张 recorded_hand_slot（如 S351 5/9、S255 4/9、S54），起手点按宽屏展开步距精确计算！
        if (!rs.err && screen.frame && screen.frame.layoutMode === 'wide' && (screen.frame.handExtraSpan || 0) > 0 &&
            Array.isArray(a.swipe.start) && a.swipe.start[1] >= 0.74) {
            var swSlot = a.hand_slot || a.fixed_hand_slot ||
                (a.recorded_hand_slot && a.recorded_hand_slot.count >= 7 ? a.recorded_hand_slot : null);
            if (swSlot && swSlot.count >= 1 && swSlot.slot >= 1 && swSlot.slot <= swSlot.count) {
                var swq = geom.handSlotPoint(swSlot.count, swSlot.slot, swSlot.layout || 'standard', screen.frame.handExtraSpan);
                var swp = screen.frame.handPoint ? screen.frame.handPoint(swq[0], swq[1]) : screen.frame.screenPoint(geom.norm(swq[0], swq[1]));
                rs = { pt: [swp[0], swp[1]] };
            }
        }
        if (rs.err) return { kind: 'wait', failed: [rs.err] };
        var re = resolvePt(a.swipe.end, 'swipe_end', false);
        if (re.err) return { kind: 'wait', failed: [re.err] };
        var s = rs.pt, e = re.pt;
        if (s[0] === e[0] && s[1] === e[1]) return { kind: 'wait', failed: ['swipe'] };
        return { kind: 'ready', input: { type: 'swipe', start: s, end: e, ms: a.swipe.milliseconds || 300 } };
    }
    var slot = a.hand_slot || a.fixed_hand_slot;
    if (slot) {
        var q = geom.handSlotPoint(slot.count, slot.slot, slot.layout || 'standard', screen.frame.handExtraSpan || 0);
        var p = screen.frame.handPoint ? screen.frame.handPoint(q[0], q[1]) : screen.frame.screenPoint(geom.norm(q[0], q[1]));
        return { kind: 'ready', input: { type: 'tap', x: p[0], y: p[1], source: 'hand_slot' } };
    }
    if (typeof a.tap === 'string') {
        var hits = screen.hit(a.tap);
        if (!hits.length) return { kind: 'wait', failed: ['tap:' + a.tap] };
        var tapX = hits[0].x, tapY = hits[0].y;
        var tLoc = locators[a.tap];
        if (tLoc && tLoc.region && tLoc.region[0] >= 0.05 && tLoc.region[2] <= 0.88 &&
            tLoc.region[1] >= 0.74 && tLoc.region[3] <= 0.88 &&
            a.tap.indexOf('skill') < 0 && a.tap.indexOf('btn') < 0 && a.tap.indexOf('button') < 0 && a.tap.indexOf('confirm') < 0 && a.tap.indexOf('cancel') < 0 && a.tap.indexOf('option') < 0 && a.tap.indexOf('choice') < 0 &&
            tapX <= Math.round(screen.frame.w * 0.76) && tapY >= Math.round(screen.frame.h * 0.74) && tapY < Math.round(screen.frame.h * 0.865)) {
            tapY = Math.round(screen.frame.h * 0.875);
        }
        return { kind: 'ready', input: { type: 'tap', x: tapX, y: tapY, source: a.tap } };
    }
    if (a.tap && Array.isArray(a.tap)) {
        var rawPt = screen.frame.screenPoint(a.tap);
        // 20:9 全面屏下，右下双列技能按钮左列（如 S370 振锋 [0.710, 0.868]）贴右安全区而非手牌左安全区
        var isWideRightColSkill = (screen.frame && screen.frame.layoutMode === 'wide' &&
            a.tap[0] >= 0.65 && a.tap[0] <= 0.78 && a.tap[1] >= 0.76 && a.tap[1] <= 0.94 &&
            !a.recorded_hand_slot && !a.fixed_hand_slot &&
            ((a.label && a.label.indexOf('发动') >= 0) ||
             (Array.isArray(a.auxiliary) && a.auxiliary.some(function (k) { return typeof k === 'string' && (k.indexOf('_skill_ready') >= 0 || k.indexOf('_battle_button') >= 0); }))));
        if (isWideRightColSkill) {
            rawPt = [
                Math.max(0, Math.min(screen.frame.w - 1, Math.round((screen.frame.w - screen.frame.safePad) - (1.0 - a.tap[0]) * screen.frame.virtualW))) + screen.frame.rect[0],
                rawPt[1]
            ];
        } else if (screen.frame && screen.frame.layoutMode === 'wide' &&
            a.tap[0] >= 0.36 && a.tap[0] <= 0.76 && a.tap[1] >= 0.76 && a.tap[1] < 0.82 &&
            Math.abs(a.tap[0] - 0.50) > 0.005) {
            // 20:9 全面屏下，战斗中手牌区第 4~10 槽固定坐标（x∈0.36..0.76, y∈0.76..0.82，排除居中 0.50 清正确认按钮）贴左安全区而非居中（如 S379 断鞅/S240）
            var cdHandTap = screen.countdownReading ? screen.countdownReading() : null;
            if (!cdHandTap || cdHandTap.layout === 'battle') {
                rawPt = [
                    Math.max(0, Math.min(screen.frame.w - 1, Math.round(screen.frame.safePad + a.tap[0] * screen.frame.virtualW))) + screen.frame.rect[0],
                    rawPt[1]
                ];
            }
        }
        var c = applyMatchedShift(a.tap, rawPt);
        // 20:9 全面屏下，7+ 张手牌的固定 1080p 坐标点击（含 recorded_hand_slot 或 skip_if 内 hand_slot_selected，如 S262 弃牌 8/8..3/8）按宽屏展开步距精确映射
        if (screen.frame && screen.frame.layoutMode === 'wide' && (screen.frame.handExtraSpan || 0) > 0 &&
            !isWideRightColSkill && c[0] === rawPt[0] && c[1] === rawPt[1] &&
            a.tap[1] >= 0.76 && a.tap[0] >= 0.06 && a.tap[0] <= 0.78) {
            var wideHs = null;
            if (a.recorded_hand_slot && a.recorded_hand_slot.count >= 7 && a.recorded_hand_slot.slot >= 1 && a.recorded_hand_slot.slot <= a.recorded_hand_slot.count) {
                wideHs = a.recorded_hand_slot;
            } else if (skipGroups && skipGroups.length) {
                for (var sgi = 0; sgi < skipGroups.length && !wideHs; sgi++) {
                    for (var sgj = 0; sgj < skipGroups[sgi].length && !wideHs; sgj++) {
                        var sLoc = locators[skipGroups[sgi][sgj]];
                        var hsCand = sLoc && (sLoc.hand_slot_selected || sLoc.hand_slot_ready);
                        if (hsCand && hsCand.count >= 7 && hsCand.slot >= 1 && hsCand.slot <= hsCand.count) {
                            var basePtHs = geom.handSlotPoint(hsCand.count, hsCand.slot, hsCand.layout || 'standard', 0);
                            if (Math.abs(basePtHs[0] / 1920.0 - a.tap[0]) <= 0.045) {
                                wideHs = hsCand;
                            }
                        }
                    }
                }
            }
            if (wideHs) {
                var wq = geom.handSlotPoint(wideHs.count, wideHs.slot, wideHs.layout || 'standard', screen.frame.handExtraSpan);
                var wp = screen.frame.handPoint ? screen.frame.handPoint(wq[0], wq[1]) : screen.frame.screenPoint(geom.norm(wq[0], wq[1]));
                c = [wp[0], wp[1]];
            }
        }
        // 20:9 全面屏下，fixed_picker_slot 选牌面板按居中宽屏面板左移规律精确落位（修复 S71/S174/S278/S486/S549）：
        // 1) 所有 fixed_picker_slot 均属于居中弹窗，绝不落入 LEFT_SAFE（修复 S278 weapon x=0.149<0.16）；
        // 2) 旧 4 槽/single_row 布局相对当前 5 槽宽面板偏右 ~95/1920，桌面 wide_equipment/wide_single_row 偏右 ~46/1920
        if (screen.frame && screen.frame.layoutMode === 'wide' && a.fixed_picker_slot &&
            c[0] === rawPt[0] && c[1] === rawPt[1] && a.tap[1] >= 0.22 && a.tap[1] <= 0.74) {
            var fps = a.fixed_picker_slot;
            var fpsLay = fps.layout || '';
            var fpsOff = 0;
            if (fps.area === 'hand' || fps.area === 'equipment') {
                if (fpsLay === '' || fpsLay === 'single_row' || fpsLay === 'single_row_cancel' || fpsLay === 'single_row_lower') {
                    fpsOff = -95 / 1920;
                } else if (fpsLay === 'wide_equipment' || fpsLay === 'wide_single_row' || fpsLay === 'wide_single_row_lower') {
                    fpsOff = -46 / 1920;
                }
            }
            var pxFps = Math.round(screen.frame.halfExtraW + (a.tap[0] + fpsOff) * screen.frame.virtualW) + screen.frame.rect[0];
            c = [Math.max(0, Math.min(screen.frame.w - 1, pxFps)), c[1]];
        }
        // 20:9 全面屏下，无 fixed_picker_slot 的选牌面板固定坐标点击自适应验证（16:9 不走此分支）：
        // 采样点位同时检验点击中心与上方白底牌头（y - 72*scale），避免「杀/闪」暗色插画误判为空槽（如 S78）
        if (screen.frame && screen.frame.layoutMode === 'wide' && !a.fixed_picker_slot && c[0] === rawPt[0] && c[1] === rawPt[1] &&
            a.tap[0] >= 0.11 && a.tap[0] <= 0.42 && a.tap[1] >= 0.24 && a.tap[1] <= 0.72) {
            var cdTap = screen.countdownReading ? screen.countdownReading() : null;
            var isPickerTap = cdTap && (
                cdTap.layout === 'card_picker' || cdTap.layout === 'skill_card_picker' ||
                cdTap.layout === 'card_picker_confirm' || cdTap.layout === 'single_row_picker' ||
                cdTap.layout === 'single_row_picker_confirm' || cdTap.layout === 'field_card_picker'
            );
            if (isPickerTap) {
                // 20:9 全面屏下，选牌面板内左端坐标（x<0.16，如 S560 [0.125, 0.333]）必为居中弹窗而非 LEFT_SAFE！
                if (a.tap[0] < 0.16) {
                    var pxCtrP = Math.round(screen.frame.halfExtraW + a.tap[0] * screen.frame.virtualW) + screen.frame.rect[0];
                    c = [Math.max(0, Math.min(screen.frame.w - 1, pxCtrP)), c[1]];
                }
                var skipBlindShift = false;
                if (matchedGroup) {
                    for (var wi = 0; wi < matchedGroup.length; wi++) {
                        var mn = matchedGroup[wi];
                        if (mn.indexOf('wugu') >= 0 || mn.indexOf('stars') >= 0 || mn.indexOf('guanxing') >= 0 || mn.indexOf('guzheng') >= 0) {
                            skipBlindShift = true; break;
                        }
                        var mLoc = locators[mn];
                        if (mLoc && mLoc.region && !mLoc.unselected_glow) {
                            var mrg = mLoc.region;
                            if (a.tap[0] >= mrg[0] - 0.02 && a.tap[0] <= mrg[2] + 0.02 &&
                                a.tap[1] >= mrg[1] - 0.02 && a.tap[1] <= mrg[3] + 0.14) {
                                skipBlindShift = true; break;
                            }
                        }
                    }
                }
                if (!skipBlindShift) {
                    var pxPick = Math.round(screen.frame.halfExtraW + (a.tap[0] - 98 / 1920) * screen.frame.virtualW) + screen.frame.rect[0];
                    pxPick = Math.max(0, Math.min(screen.frame.w - 1, pxPick));
                    var probeLuma = function (pxX, pxY) {
                        var pObj = screen.frame.readRectPixels(Math.max(0, pxX - screen.frame.rect[0] - 12), Math.max(0, pxY - screen.frame.rect[1] - 12), 24, 24, false);
                        var pn = pObj.w * pObj.h, ps = 0;
                        for (var pi = 0; pi < pn; pi++) {
                            var pc = pObj.px[pi];
                            ps += 0.299 * ((pc >> 16) & 255) + 0.587 * ((pc >> 8) & 255) + 0.114 * (pc & 255);
                        }
                        return pn > 0 ? (ps / (pn * 255)) : 0;
                    };
                    var topOffY = Math.round(72 * (screen.frame.scale || 1.0));
                    var lumaCur = Math.max(probeLuma(c[0], c[1]), probeLuma(c[0], Math.max(20, c[1] - topOffY)));
                    var lumaSh = Math.max(probeLuma(pxPick, c[1]), probeLuma(pxPick, Math.max(20, c[1] - topOffY)));
                    if ((lumaCur < 0.36 && lumaSh >= 0.44) || (lumaCur < 0.43 && lumaSh >= 0.48 && (lumaSh - lumaCur) >= 0.14)) {
                        c = [pxPick, c[1]];
                    }
                }
            }
        }
        return { kind: 'ready', input: { type: 'tap', x: c[0], y: c[1], source: 'coord' } };
    }
    return { kind: 'ready', input: null };
}

function percentile(arr, p) {
    if (!arr.length) return 0;
    var copy = arr.slice().sort(function (a, b) { return a - b; });
    var idx = Math.min(copy.length - 1, Math.floor(copy.length * p));
    return copy[idx];
}

/**
 * 执行一整关并输出详细性能统计。
 */
function runStage(opts) {
    var stage = opts.stage;
    var locators = opts.locators;
    var intervalMs = opts.intervalMs !== undefined ? opts.intervalMs : 40;
    var onEvent = opts.onEvent || function () {};
    var shouldStop = opts.shouldStop || function () { return false; };
    var actions = stage.actions || [];
    var resumeAt = opts.resumeAt || 0;

    // 预加载模板（计入启动耗时，避免污染单帧评估指标）
    var preload = loc.preloadStageTemplates(opts.ctx, locators);
    onEvent({ type: 'preload', loaded: preload.loaded, ms: preload.ms });

    var stageStart = nowMs();
    var capTimes = [];
    var evalTimes = [];
    var stepLogs = [];
    var totalSettleMs = 0;
    var totalStepsExecuted = 0;
    var totalSkipped = 0;
    var outcome = 'actions_done';
    var lastInputAt = 0;
    var lastWasConfirm = false;
    var lastWasEndPlay = false;
    var lastWasCancelResp = false;
    var lastWasPindian = false;
    var lastWasNullifyWait = false;
    var lastTapAction = null;
    var lastTapPt = null;

    for (var idx = resumeAt; idx < actions.length; idx++) {
        var a = actions[idx];
        if (a.skill) {
            throw new Error('第 ' + stage.stage + ' 关第 ' + (idx + 1) + ' 步含 skill「' + a.skill + '」，暂不支持');
        }
        var timeoutSec = (a.timeout != null ? a.timeout : 8);
        if (idx === 0 && timeoutSec < 18) timeoutSec = 18;
        if (opts.maxTimeoutSec && opts.maxTimeoutSec > 0) {
            var hasDeathWait = (Array.isArray(a.expect) && a.expect.some(function (nm) {
                return nm.indexOf('_dead') >= 0 || nm.indexOf('_defeated') >= 0 ||
                    nm.indexOf('_fallen') >= 0 || nm.indexOf('_dying') >= 0 || nm.indexOf('_rescue') >= 0;
            })) || !!(a.label && (a.label.indexOf('求桃') >= 0 || a.label.indexOf('濒死') >= 0 || a.label.indexOf('救援') >= 0 || a.label.indexOf('阵亡') >= 0 || a.label.indexOf('击倒') >= 0));
            var isReturnToPlayPhase = lastWasCancelResp && Array.isArray(a.expect) &&
                (a.expect.indexOf('battle_idle') >= 0 || a.expect.indexOf('guide_cancel') >= 0);
            var isDiscardPhaseWait = (a.label || '').indexOf('弃牌阶段') >= 0;
            var isWaitOwnTurn = !!(a.label && (a.label.indexOf('己方回合') >= 0 || a.label.indexOf('回到出牌') >= 0 ||
                a.label.indexOf('等下回合') >= 0 || a.label.indexOf('等待下一回合') >= 0 || a.label.indexOf('等敌方回合') >= 0));
            var capSec = (hasDeathWait || timeoutSec >= 30) ? Math.max(opts.maxTimeoutSec, Math.min(timeoutSec + 12, 65)) :
                ((lastWasEndPlay || isWaitOwnTurn) ? Math.max(opts.maxTimeoutSec, 35) :
                ((isReturnToPlayPhase || lastWasPindian || lastWasNullifyWait || isDiscardPhaseWait) ? Math.max(opts.maxTimeoutSec, 22) :
                ((idx === 0 || timeoutSec >= 20) ? Math.max(opts.maxTimeoutSec, 22) : opts.maxTimeoutSec)));
            if (timeoutSec > capSec) timeoutSec = capSec;
            if ((hasDeathWait || lastWasEndPlay || isWaitOwnTurn) && timeoutSec < capSec) timeoutSec = capSec;
        }
        var timeoutMs = timeoutSec * 1000;
        var stableMs = a.stable_ms || 0;
        // 对齐 8.5 await_hand_shift：出牌确认后或开局摸牌后，若下一步是手牌选牌/坐标点击，须等手牌滑动动画完全落稳
        var tapLoc = (typeof a.tap === 'string') ? locators[a.tap] : null;
        var swipeStartLoc = (a.swipe && typeof a.swipe.start === 'string') ? locators[a.swipe.start] : null;
        var isHandReadyTap = !!((tapLoc && tapLoc.hand_template && (tapLoc.hand_state || 'ready') === 'ready') ||
            (swipeStartLoc && swipeStartLoc.hand_template && (swipeStartLoc.hand_state || 'ready') === 'ready'));
        var isHandTplTap = !!(tapLoc && tapLoc.template && tapLoc.region &&
            tapLoc.region[1] >= 0.74 && tapLoc.region[2] <= 0.78 && tapLoc.region[0] >= 0.05);
        var isHandSlotTap = !!(a.hand_slot || a.fixed_hand_slot || (tapLoc && (tapLoc.hand_slot_ready || tapLoc.hand_slot_present)));
        var isRawHandAction = (Array.isArray(a.tap) && a.tap[1] >= 0.74) ||
            (a.swipe && Array.isArray(a.swipe.start) && a.swipe.start[1] >= 0.74);
        var onlyGenericExpect = Array.isArray(a.expect) && a.expect.length > 0 && a.expect.every(function (nm) {
            return nm === 'battle_idle' || nm === 'battle_disabled_confirm' || nm === 'battle_countdown';
        });
        var needHandShiftWait = (isHandReadyTap || isRawHandAction || isHandSlotTap) && lastWasConfirm;
        if (idx === 0 && (isRawHandAction || isHandSlotTap) && onlyGenericExpect && stableMs < 750) {
            stableMs = 750;
        } else if (idx === 0 && (isRawHandAction || isHandSlotTap || isHandReadyTap) && stableMs < 450) {
            // 开局首步选牌防吞点：等开场横幅/发牌动画彻底落稳再点击
            stableMs = 450;
        } else if ((isRawHandAction || isHandSlotTap) && lastWasConfirm && stableMs < 450) {
            // 确认出牌/技能给牌后（如遗计、无中生有、出1槽牌后2/3槽左滑），须等手牌滑动动画完全落稳 >=450ms 再按槽位点击，杜绝误点滑移中的旧牌！
            stableMs = 450;
        }

        var t0 = nowMs();
        var stableSince = null;
        var retrySince = null;
        var skipSince = null;
        var reTappedPrev = false;
        var lastReadyPt = null;
        var cancelPromptSince = null;
        var lastAutoCancelAt = 0;
        var labelStr = a.label || '';
        var hasConfirmRegionExpect = Array.isArray(a.expect) && a.expect.some(function (nm) {
            var lc = locators[nm];
            var r = lc && lc.region;
            return !!(r && r[0] >= 0.40 && r[0] <= 0.45 && r[2] >= 0.51 && r[2] <= 0.56 && r[1] >= 0.62 && r[3] <= 0.70);
        });
        var isSkillRespStep = (labelStr.indexOf('龙胆') >= 0 || labelStr.indexOf('借刀') >= 0 ||
            labelStr.indexOf('响应') >= 0 || labelStr.indexOf('出闪') >= 0 || labelStr.indexOf('出杀') >= 0);
        var allowAutoCancel = (labelStr.indexOf('取消') < 0 && labelStr.indexOf('不救') < 0 && labelStr.indexOf('无懈') < 0) &&
            (!Array.isArray(a.expect) || (
                a.expect.indexOf('battle_cancel_button') < 0 &&
                a.expect.indexOf('battle_disabled_confirm') < 0 &&
                a.expect.indexOf('battle_active_confirm') < 0
            )) &&
            (a.tap !== 'battle_cancel_button');
        var input = null, skipped = false, ended = null;
        var stepFrames = 0;
        var stepEvalSum = 0;
        var stepCapSum = 0;
        var lastFailed = [], lastDebug = {};

        while (true) {
            if (shouldStop()) throw new Error('用户停止');

            var tc0 = nowMs();
            var frame = opts.screenOf();
            var capMs = nowMs() - tc0;
            capTimes.push(capMs);
            stepCapSum += capMs;

            var ev, debugSnap, autoCancelPt = null;
            var te0 = nowMs();
            try {
                var screen = new loc.Screen(frame, opts.ctx);
                ev = evaluate(screen, a, locators, idx > 0);
                debugSnap = screen.debug;
                // 对齐 8.42 optional_prompts：关闭“无牌跳过”后，敌方回合弹出无牌可出询问时，持续 >1.8s 自动点取消（严禁在 battle_idle 结束出牌态或宽屏确认/响应步骤误点！）
                var allowAutoCancelHere = allowAutoCancel && !(frame && frame.isNonStandard && (hasConfirmRegionExpect || isSkillRespStep));
                if (ev.kind === 'wait' && allowAutoCancelHere && !opts.dryRun &&
                    locators['battle_disabled_confirm'] && locators['battle_cancel_button'] &&
                    screen.hit('battle_plus').length > 0 &&
                    (!locators['battle_idle'] || screen.hit('battle_idle').length === 0) &&
                    screen.hit('battle_disabled_confirm').length > 0) {
                    var cHits = screen.hit('battle_cancel_button');
                    if (cHits.length > 0) {
                        var tNow = nowMs();
                        if (cancelPromptSince === null) cancelPromptSince = tNow;
                        if (tNow - cancelPromptSince >= 1800 && tNow - lastAutoCancelAt >= 1500) {
                            autoCancelPt = cHits[0];
                            lastAutoCancelAt = tNow;
                            cancelPromptSince = null;
                        }
                    } else {
                        cancelPromptSince = null;
                    }
                } else if (ev.kind !== 'wait') {
                    cancelPromptSince = null;
                }
            } finally {
                frame.recycle();
            }
            var evMs = nowMs() - te0;
            evalTimes.push(evMs);
            stepEvalSum += evMs;
            stepFrames++;

            if (autoCancelPt) {
                opts.device.click(autoCancelPt.x, autoCancelPt.y);
                onEvent({ type: 'auto_cancel', index: idx, x: autoCancelPt.x, y: autoCancelPt.y });
                sleep(250);
                continue;
            }

            if (ev.kind === 'ended') {
                ended = ev.outcome;
                break;
            }
            if (ev.kind === 'skip') {
                // 20:9 全面屏下 skip_if 要求持续 >=220ms 二次确认（纯阵亡模板 skip_if 如 S385 要求 >=650ms，彻底防火焰/受击动画闪光误跳；16:9 原样直跳）
                if (frame && frame.layoutMode === 'wide') {
                    var nowSk = nowMs();
                    var skGrps = Array.isArray(a.skip_if) ? a.skip_if : [];
                    var isDeadOnlySkip = skGrps.length > 0 && skGrps.every(function (g) {
                        var arr = Array.isArray(g) ? g : [g];
                        return arr.length === 1 && typeof arr[0] === 'string' &&
                            (arr[0].indexOf('_dead') >= 0 || arr[0].indexOf('_defeated') >= 0 || arr[0].indexOf('_fallen') >= 0);
                    });
                    var reqSkipMs = isDeadOnlySkip ? 650 : 220;
                    if (skipSince === null) {
                        skipSince = nowSk;
                        sleep(70);
                        continue;
                    }
                    if (nowSk - skipSince < reqSkipMs) {
                        sleep(70);
                        continue;
                    }
                }
                skipped = true;
                break;
            } else {
                skipSince = null;
            }
            if (ev.kind === 'retry') {
                var nowR = nowMs();
                if (retrySince === null) retrySince = nowR;
                if (nowR - retrySince >= 1200) {
                    throw new Error('retry_if 命中（第 ' + (idx + 1) + ' 步）');
                }
                lastFailed = ['retry_if_debounce'];
                if (intervalMs > 0) sleep(intervalMs);
                continue;
            } else {
                retrySince = null;
            }
            if (ev.kind === 'ready') {
                var nowT = nowMs();
                var wideHandTpl = !!(frame && frame.isNonStandard && isHandTplTap);
                var effNeedShift = needHandShiftWait || (wideHandTpl && lastWasConfirm);
                // 手牌左滑防抖：确认出牌后 450ms 内等待牌位静止（连续命中且坐标位移 <= 3px）
                if (effNeedShift && (nowT - lastInputAt) < 450) {
                    lastFailed = ['await_hand_shift'];
                    stableSince = null;
                    lastReadyPt = null;
                } else {
                    var reqStable = stableMs;
                    // 20:9 下距离上次确认已超 1200ms 且带具体定位器（如 S457 牌桌短暂南蛮 550ms），手牌早已落稳，不再叠加合成 450ms 等待以免错失瞬时牌面！
                    if (frame && frame.isNonStandard && !onlyGenericExpect && (nowT - lastInputAt) >= 1200 && reqStable > (a.stable_ms || 0)) {
                        reqStable = a.stable_ms || 0;
                    }
                    if (wideHandTpl && reqStable < 100) reqStable = 100;
                    else if (isHandReadyTap && reqStable < 60) reqStable = 60;
                    if (reqStable > 0) {
                        var moved = (lastReadyPt && ev.input && ev.input.x !== undefined &&
                            (Math.abs(ev.input.x - lastReadyPt[0]) > 3 || Math.abs(ev.input.y - lastReadyPt[1]) > 3));
                        if (stableSince === null || moved) {
                            stableSince = nowT;
                            lastReadyPt = (ev.input && ev.input.x !== undefined) ? [ev.input.x, ev.input.y] : null;
                        }
                        if (nowT - stableSince >= reqStable) {
                            input = ev.input;
                            break;
                        }
                    } else {
                        input = ev.input;
                        break;
                    }
                }
            } else {
                stableSince = null;
                lastReadyPt = null;
                lastFailed = ev.failed || [];
                lastDebug = debugSnap || {};
            }

            // 防开局/过场/弹窗淡入吞点补点：若等待超过 2.8s 且上一步 tap 仍处于完全相同就绪态（说明上次点击被动画吞掉），自动补点 1 次
            if (!reTappedPrev && lastTapPt && lastTapAction &&
                (idx === 1 || lastTapAction.allow_re_tap || (frame && frame.layoutMode === 'wide')) &&
                !opts.dryRun && (nowMs() - t0) >= 2800 && (nowMs() - t0) < timeoutMs - 1200) {
                var fPrev = opts.screenOf();
                var prevStillReady = false;
                try {
                    var scPrev = new loc.Screen(fPrev, opts.ctx);
                    var evPrev = evaluate(scPrev, lastTapAction, locators, false);
                    prevStillReady = (evPrev.kind === 'ready');
                } finally {
                    fPrev.recycle();
                }
                if (prevStillReady) {
                    reTappedPrev = true;
                    opts.device.click(lastTapPt[0], lastTapPt[1]);
                    lastInputAt = nowMs();
                    sleep(350);
                    continue;
                }
            }

            if (nowMs() - t0 > timeoutMs) {
                var msg = '第 ' + (idx + 1) + '/' + actions.length + ' 步超时(' + timeoutSec + 's): ' + (a.label || '') + ' | 缺失: ' + lastFailed.join(', ');
                onEvent({ type: 'timeout', index: idx, action: a, failed: lastFailed, debug: lastDebug, frames: stepFrames });
                throw new ScreenTimeout(msg, lastFailed, lastDebug);
            }
            if (intervalMs > 0) sleep(intervalMs);
        }

        if (ended) {
            outcome = ended;
            onEvent({ type: 'ended', outcome: ended, index: idx });
            break;
        }

        var waitedMs = nowMs() - t0;
        if (skipped) {
            totalSkipped++;
            stepLogs.push({ i: idx + 1, label: a.label || '', status: 'skip', waitedMs: waitedMs, frames: stepFrames, evalMs: stepEvalSum });
            onEvent({ type: 'skipped', index: idx, action: a, waitedMs: waitedMs, frames: stepFrames });
            continue;
        }

        totalStepsExecuted++;
        if (opts.dryRun) {
            stepLogs.push({ i: idx + 1, label: a.label || '', status: 'dry', waitedMs: waitedMs, frames: stepFrames, evalMs: stepEvalSum });
            onEvent({ type: 'ready', index: idx, action: a, input: input, waitedMs: waitedMs, frames: stepFrames });
            continue;
        }

        if (input) {
            var swAutoConfirmed = false;
            if (input.type === 'swipe') {
                lastTapAction = null; lastTapPt = null;
                var isHandPlaySwipe = !!(a.swipe && ((Array.isArray(a.swipe.start) && a.swipe.start[1] >= 0.74) ||
                    (typeof a.swipe.start === 'string' && input.start && input.start[1] >= Math.round(Math.min(device.width, device.height) * 0.73))));
                if (isHandPlaySwipe) {
                    // 手游端所有手牌拖拽出牌（指向敌将或中央出牌区，含定位器字符串起点）统一转为「点牌 -> 必要时点目标 -> 点确定」：
                    // 彻底规避无障碍 swipe() 速度丢拖、非指向牌（南蛮/无中/酒/装备）无法拖出、以及摸牌动画尾帧吞点！
                    var isTargetHero = !(Array.isArray(a.swipe.end) && a.swipe.end[1] >= 0.42 && a.swipe.end[1] <= 0.65);
                    var cardStartY = Math.max(input.start[1], Math.round(Math.min(device.width, device.height) * 0.875));
                    var cardPlayed = false;
                    for (var tryStart = 0; tryStart < 2 && !cardPlayed; tryStart++) {
                        opts.device.click(input.start[0], cardStartY);
                        var gotConfirmPt = null, gotCancel = false;
                        for (var p1 = 0; p1 < 4; p1++) {
                            sleep(p1 === 0 ? 220 : 180);
                            var f1 = opts.screenOf();
                            try {
                                var s1 = new loc.Screen(f1, opts.ctx);
                                var hCf1 = s1.hit('battle_active_confirm');
                                if (hCf1 && hCf1.length > 0) { gotConfirmPt = hCf1[0]; break; }
                                var hCn1 = s1.hit('battle_cancel_button');
                                if (hCn1 && hCn1.length > 0) { gotCancel = true; break; }
                            } finally {
                                if (f1 && f1.recycle) f1.recycle();
                            }
                        }
                        if (gotConfirmPt) {
                            opts.device.click(gotConfirmPt.x, gotConfirmPt.y);
                            swAutoConfirmed = true;
                            cardPlayed = true;
                        } else if (gotCancel && isTargetHero) {
                            for (var tryEnd = 0; tryEnd < 2 && !cardPlayed; tryEnd++) {
                                opts.device.click(input.end[0], input.end[1]);
                                for (var p2 = 0; p2 < 4; p2++) {
                                    sleep(p2 === 0 ? 200 : 180);
                                    var f2 = opts.screenOf();
                                    var hCf2 = null;
                                    try {
                                        var s2 = new loc.Screen(f2, opts.ctx);
                                        var res2 = s2.hit('battle_active_confirm');
                                        if (res2 && res2.length > 0) hCf2 = res2[0];
                                    } finally {
                                        if (f2 && f2.recycle) f2.recycle();
                                    }
                                    if (hCf2) {
                                        opts.device.click(hCf2.x, hCf2.y);
                                        swAutoConfirmed = true;
                                        cardPlayed = true;
                                        break;
                                    }
                                }
                            }
                        } else if (!gotCancel) {
                            // 首击可能被摸牌/弹幕动画吞掉，短暂等待后重击一次
                            sleep(260);
                        }
                    }
                    if (!cardPlayed) {
                        // 极端兜底：回退原始慢速拖拽
                        var swDxF = input.end[0] - input.start[0], swDyF = input.end[1] - input.start[1];
                        var swDistF = Math.sqrt(swDxF * swDxF + swDyF * swDyF);
                        var swMsF = Math.max(480, Math.min(650, Math.round(swDistF * 0.75)));
                        opts.device.swipe(input.start[0], input.start[1], input.end[0], input.end[1], swMsF);
                    }
                } else {
                    var swDx = input.end[0] - input.start[0], swDy = input.end[1] - input.start[1];
                    var swDist = Math.sqrt(swDx * swDx + swDy * swDy);
                    var swMs = Math.max(60, Math.round(input.ms || 300));
                    if (swDist >= 320) {
                        var minSwMs = Math.min(620, Math.max(420, Math.round(swDist * 0.72)));
                        if (swMs < minSwMs) swMs = minSwMs;
                    }
                    opts.device.swipe(input.start[0], input.start[1], input.end[0], input.end[1], swMs);
                }
            } else {
                opts.device.click(input.x, input.y);
                var isConfirmTap = Array.isArray(a.expect) && a.expect.indexOf('battle_active_confirm') >= 0;
                // 宽屏下切换态点击（手牌选牌、选牌器/目标点选，连点两次会取消选中，如 S145/S280/S385），除首步/显式 allow_re_tap 外严禁加入宽屏自动补点！
                var isHandToggleTap = !!(input.y >= Math.round(Math.min(device.width, device.height) * 0.74) &&
                    input.x <= Math.round(Math.max(device.width, device.height) * 0.78) &&
                    !a.allow_re_tap);
                var isToggleSelectionTap = false;
                if (frame && frame.isNonStandard && !a.allow_re_tap) {
                    if (Array.isArray(a.expect) && a.expect.some(function (nm) {
                        var lc = locators[nm];
                        return (typeof nm === 'string' && (nm.indexOf('_not_selected') >= 0 || nm.indexOf('unselected') >= 0)) ||
                            !!(lc && lc.unselected_glow !== undefined);
                    })) isToggleSelectionTap = true;
                    if (!isToggleSelectionTap && Array.isArray(a.skip_if)) {
                        var skFlat = [];
                        for (var ski = 0; ski < a.skip_if.length; ski++) {
                            if (Array.isArray(a.skip_if[ski])) skFlat = skFlat.concat(a.skip_if[ski]);
                            else skFlat.push(a.skip_if[ski]);
                        }
                        if (skFlat.some(function (nm) {
                            return typeof nm === 'string' && nm.indexOf('_selected') >= 0 && nm.indexOf('unselected') < 0 && nm.indexOf('not_selected') < 0;
                        })) isToggleSelectionTap = true;
                    }
                    // 若点击座位区（y<=0.62）且下一步 expect 含 *_selected 选中框（如 S2 点关羽、S3 点董卓），连点两次会取消选中，严禁自动补点！
                    if (!isToggleSelectionTap && idx + 1 < actions.length &&
                        input.y <= Math.round(Math.min(device.width, device.height) * 0.62)) {
                        var nextExp = actions[idx + 1] && actions[idx + 1].expect;
                        if (Array.isArray(nextExp) && nextExp.some(function (nm) {
                            var nlc = locators[nm];
                            return (typeof nm === 'string' && nm.indexOf('_selected') >= 0 && nm.indexOf('unselected') < 0 && nm.indexOf('not_selected') < 0) ||
                                !!(nlc && nlc.selected_glow !== undefined);
                        })) isToggleSelectionTap = true;
                    }
                }
                // 宽屏下若确认步附带唯一提示词定位器（如 g456_yinghun_confirmation_prompt），亦允许淡入吞点后补点 1 次；纯通用 battle_active_confirm 不补点防连点
                var hasUniqueConfirmGuard = isConfirmTap && Array.isArray(a.expect) && a.expect.length >= 2;
                if ((!isConfirmTap || hasUniqueConfirmGuard) && (!isHandToggleTap || idx === 0) && (!isToggleSelectionTap || idx === 0)) {
                    lastTapAction = a;
                    lastTapPt = [input.x, input.y];
                } else {
                    lastTapAction = null;
                    lastTapPt = null;
                }
            }
            lastInputAt = nowMs();
            lastWasConfirm = swAutoConfirmed || !!a.fixed_picker_slot || (a.tap === 'battle_active_confirm') ||
                (Array.isArray(a.expect) && a.expect.some(function (k) {
                    return typeof k === 'string' && (k === 'battle_active_confirm' || k.indexOf('_green') >= 0 || k.indexOf('_confirm') >= 0);
                })) ||
                !!(a.label && (a.label.indexOf('确认') >= 0 || a.label.indexOf('确定') >= 0 || a.label.indexOf('重铸') >= 0 || a.label.indexOf('急援') >= 0)) ||
                (typeof a.tap === 'string' && a.tap.indexOf('reforge') >= 0);
            lastWasEndPlay = (typeof a.tap === 'string' && a.tap.indexOf('end_play') >= 0) ||
                (a.label && a.label.indexOf('结束出牌') >= 0);
            lastWasCancelResp = (a.tap === 'guide_cancel') ||
                (Array.isArray(a.expect) && a.expect.indexOf('guide_cancel') >= 0 && a.label &&
                    (a.label.indexOf('取消') >= 0 || a.label.indexOf('放弃') >= 0 || a.label.indexOf('不发动') >= 0));
            lastWasPindian = !!(a.label && a.label.indexOf('拼点') >= 0);
            lastWasNullifyWait = !!(a.label && a.label.indexOf('无懈') >= 0 && (a.label.indexOf('等待') >= 0 || a.label.indexOf('自动') >= 0));
            var settleMs = Math.round((a.settle != null ? a.settle : 0) * 1000);
            // 全局最小稳定时间防吞点：部分老关卡配方 settle 仅 0.08s，手游端动画未落稳会吞掉下一步点击
            if (settleMs < 240) settleMs = 240;
            // 遗计/选项按钮（「交出1张牌」等）点击后有 ~500ms 切牌动画
            if (settleMs < 680 && ((a.label && (a.label.indexOf('交出') >= 0 || a.label.indexOf('遗计') >= 0 || a.label.indexOf('重铸') >= 0)) || (typeof a.tap === 'string' && (a.tap.indexOf('_give') >= 0 || a.tap.indexOf('_choice') >= 0 || a.tap.indexOf('reforge') >= 0)))) {
                settleMs = 680;
            }
            if (settleMs < 900 && a.fixed_picker_slot) {
                settleMs = 900;
            }
            // 顺手牵羊/选牌面板/五灵确定摸牌后有 ~900-1100ms 飞牌入手动画，否则下一步按槽位拖牌会被吞
            if (settleMs < 1100 && Array.isArray(a.expect) && a.expect.some(function (k) {
                return typeof k === 'string' && (k.indexOf('wuling_green') >= 0 || k.indexOf('wuling_confirm') >= 0);
            })) {
                settleMs = 1100;
            }
            if (settleMs < 950 && Array.isArray(a.expect) && a.expect.some(function (k) {
                return typeof k === 'string' && (k.indexOf('picker_progress') >= 0 || k.indexOf('table_picker_timer') >= 0);
            })) {
                settleMs = 950;
            }
            totalSettleMs += settleMs;
            stepLogs.push({
                i: idx + 1, label: a.label || '', status: input.type,
                source: input.source || input.type,
                waitedMs: waitedMs, settleMs: settleMs, frames: stepFrames,
                avgCapMs: Math.round(stepCapSum / Math.max(1, stepFrames) * 10) / 10,
                avgEvalMs: Math.round(stepEvalSum / Math.max(1, stepFrames) * 10) / 10
            });
            onEvent({
                type: 'tap', index: idx, action: a, input: input,
                waitedMs: waitedMs, frames: stepFrames,
                avgEvalMs: stepEvalSum / Math.max(1, stepFrames)
            });
            if (settleMs > 0) sleep(settleMs);
        } else {
            stepLogs.push({ i: idx + 1, label: a.label || '', status: 'guard', waitedMs: waitedMs, frames: stepFrames, evalMs: stepEvalSum });
            onEvent({ type: 'ready', index: idx, action: a, input: null, waitedMs: waitedMs, frames: stepFrames });
        }
    }

    // 动作全部执行完后，额外最多等 15s 确认最终胜负（若敌方终局濒死求桃且确定按钮灰置，自动点取消加快结算）
    if (outcome === 'actions_done' && !opts.dryRun && opts.waitFinalResult !== false) {
        var wt0 = nowMs();
        var lastEndCancel = 0;
        while (!shouldStop() && nowMs() - wt0 < 15000) {
            var f2 = opts.screenOf();
            var resOutcome = null;
            var endCancelPt = null;
            try {
                var sc2 = new loc.Screen(f2, opts.ctx);
                if (locators['defeat'] && sc2.hit('defeat').length) resOutcome = 'defeat';
                else if (locators['mvp'] && sc2.hit('mvp').length) resOutcome = 'mvp';
                else if (locators['victory'] && sc2.hit('victory').length) resOutcome = 'victory';
                else if (locators['result_back'] && sc2.hit('result_back').length) resOutcome = 'result_back';
                else if (locators['result_back_center'] && sc2.hit('result_back_center').length) resOutcome = 'result_back';
                else if (locators['battle_disabled_confirm'] && locators['battle_cancel_button'] &&
                         nowMs() - lastEndCancel >= 1500 &&
                         sc2.hit('battle_disabled_confirm').length > 0) {
                    var ch2 = sc2.hit('battle_cancel_button');
                    if (ch2.length > 0) endCancelPt = ch2[0];
                }
            } finally {
                f2.recycle();
            }
            if (resOutcome) { outcome = resOutcome; break; }
            if (endCancelPt) {
                lastEndCancel = nowMs();
                opts.device.click(endCancelPt.x, endCancelPt.y);
            }
            sleep(150);
        }
    }

    var totalMs = nowMs() - stageStart;
    var sumCap = 0, sumEv = 0, maxEv = 0, maxCap = 0;
    for (var ci = 0; ci < capTimes.length; ci++) { sumCap += capTimes[ci]; if (capTimes[ci] > maxCap) maxCap = capTimes[ci]; }
    for (var vi = 0; vi < evalTimes.length; vi++) { sumEv += evalTimes[vi]; if (evalTimes[vi] > maxEv) maxEv = evalTimes[vi]; }

    var summary = {
        stage: stage.stage,
        title: stage.title || '',
        outcome: outcome,
        totalActions: actions.length,
        executed: totalStepsExecuted,
        skipped: totalSkipped,
        preloadTemplates: preload.loaded,
        preloadMs: preload.ms,
        totalMs: totalMs,
        totalSettleMs: totalSettleMs,
        totalFrames: evalTimes.length,
        captureMs: {
            avg: Math.round((sumCap / Math.max(1, capTimes.length)) * 10) / 10,
            p95: percentile(capTimes, 0.95),
            max: maxCap
        },
        evalMs: {
            avg: Math.round((sumEv / Math.max(1, evalTimes.length)) * 10) / 10,
            p95: percentile(evalTimes, 0.95),
            max: maxEv
        },
        steps: stepLogs
    };
    onEvent({ type: 'done', summary: summary });
    return summary;
}

module.exports = {
    evaluate: evaluate,
    runStage: runStage,
    ScreenTimeout: ScreenTimeout,
    groups: groups
};
