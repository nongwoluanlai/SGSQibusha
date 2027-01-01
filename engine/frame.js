// -*- coding: utf-8 -*-
// frame.js —— 零泄漏、OpenCV C++ 原生加速 + 多分辨率（16:9 / 全面屏 18:9~21:9 / 平板 16:10~4:3）自适应帧封装

var Bitmap = android.graphics.Bitmap;

var CV = null;
function initOpenCv() {
    if (CV !== null) return CV;
    try {
        if (typeof images !== 'undefined' && images.initOpenCvIfNeeded) {
            images.initOpenCvIfNeeded();
        }
        if (typeof org !== 'undefined' && org.opencv && org.opencv.core && org.opencv.core.Core) {
            CV = {
                Core: org.opencv.core.Core,
                Mat: org.opencv.core.Mat,
                Rect: org.opencv.core.Rect,
                Size: org.opencv.core.Size,
                Scalar: org.opencv.core.Scalar,
                Imgproc: org.opencv.imgproc.Imgproc,
                Utils: org.opencv.android.Utils,
                diffBuf: new org.opencv.core.Mat(),
                resizeBuf: new org.opencv.core.Mat(),
                matchResBuf: new org.opencv.core.Mat(),
                searchTplBuf: new org.opencv.core.Mat()
            };
            return CV;
        }
    } catch (e) {}
    CV = false;
    return false;
}

var _bufCache = {};
function getScratchBuf(len) {
    var cap = ((len + 4095) >> 12) << 12;
    if (!_bufCache[cap]) _bufCache[cap] = util.java.array('int', cap);
    return _bufCache[cap];
}

var BASE_AR = 16 / 9;

var _cachedCutoutPx = -1;
/** 读取硬件挖孔/刘海安全区内缩像素（无挖孔模拟器/直屏返回 0；全面屏挖孔手机返回真实安全区像素） */
function detectDisplayCutoutPx() {
    if (_cachedCutoutPx >= 0) return _cachedCutoutPx;
    var inset = 0;
    try {
        if (typeof context !== 'undefined' && context) {
            var wm = context.getSystemService('window');
            var dc = null;
            try {
                if (wm && wm.getCurrentWindowMetrics) {
                    var wi = wm.getCurrentWindowMetrics().getWindowInsets();
                    if (wi && wi.getDisplayCutout) dc = wi.getDisplayCutout();
                }
            } catch (e1) {}
            if (!dc) {
                try {
                    var disp = wm && wm.getDefaultDisplay ? wm.getDefaultDisplay() : null;
                    if (disp && disp.getCutout) dc = disp.getCutout();
                } catch (e2) {}
            }
            if (dc) {
                inset = Math.max(
                    dc.getSafeInsetLeft ? dc.getSafeInsetLeft() : 0,
                    dc.getSafeInsetRight ? dc.getSafeInsetRight() : 0,
                    dc.getSafeInsetTop ? dc.getSafeInsetTop() : 0,
                    dc.getSafeInsetBottom ? dc.getSafeInsetBottom() : 0
                );
            }
        }
    } catch (e) {}
    _cachedCutoutPx = Math.max(0, inset);
    return _cachedCutoutPx;
}

/**
 * screenMode:
 *   'auto'       — 自动适配（16:9 等比；全面屏 >16:9 按高度等比 + 左/中/右三区安全区锚点 + 局部搜图；平板 <16:9 按宽度等比居中）
 *   'center16x9' — 强制按 16:9 居中裁切（适合带左右黑边/上下黑边的机型）
 *   'stretch'    — 铺满全屏线性映射（旧版兼容模式）
 */
function Frame(image, rect, screenMode) {
    this.image = image;
    this.bmp = image.getBitmap ? image.getBitmap() : image;
    this.cv = initOpenCv();
    this._mat = null;
    this._handBand = null;
    this._handMat = null;
    this._handMatOwned = false;
    this._handBandFullMat = null;
    this._promptBandMat = null;
    this._recycled = false;

    var bw = this.bmp.getWidth();
    var bh = this.bmp.getHeight();
    this.rect = rect || [0, 0, bw, bh];
    this.w = this.rect[2];
    this.h = this.rect[3];
    this.screenMode = screenMode || 'auto';

    var ar = this.w / Math.max(1, this.h);
    if (this.screenMode === 'stretch' || Math.abs(ar - BASE_AR) <= 0.04) {
        this.layoutMode = '16:9';
        this.scale = this.h / 1080.0;
        this.virtualW = this.w;
        this.virtualH = this.h;
        this.extraW = 0;
        this.halfExtraW = 0;
        this.extraH = 0;
        this.halfExtraH = 0;
        this.safePad = 0;
        this.handExtraSpan = 0;
        this.isNonStandard = false;
        this.is195 = false;
    } else if (ar > BASE_AR + 0.04) {
        // 全面屏（18:9 / 19.5:9 / 20:9 / 21:9 等）：按高度等比缩放，禁止横向拉伸模板
        this.layoutMode = (this.screenMode === 'center16x9') ? 'center16x9' : 'wide';
        this.scale = this.h / 1080.0;
        this.virtualW = 1920.0 * this.scale;
        this.virtualH = this.h;
        this.extraW = Math.max(0, this.w - this.virtualW);
        this.halfExtraW = this.extraW * 0.5;
        this.extraH = 0;
        this.halfExtraH = 0;
        // 全面屏左右挖孔/圆角安全区内缩：无硬件挖孔（如 MuMu 20:9 / 直屏）为 0，有挖孔手机取真实挖孔与经验值较大者
        if (this.layoutMode === 'center16x9') {
            this.safePad = this.halfExtraW;
        } else {
            var cutoutPx = detectDisplayCutoutPx();
            this.safePad = cutoutPx > 0 ? Math.min(this.halfExtraW, Math.max(cutoutPx, this.extraW * 0.25)) : 0;
        }
        this.handExtraSpan = (this.layoutMode === 'wide') ? Math.max(0, (this.extraW - 2 * this.safePad) / this.scale) : 0;
        this.isNonStandard = true;
        // 19.5:9 常见全面屏（如 2340×1080，ar ∈ [2.10, 2.20)，与 16:9 和 20:9 严格隔离）
        this.is195 = (this.layoutMode === 'wide' && ar >= 2.10 && ar < 2.20);
    } else {
        // 平板/窄屏（16:10 / 4:3 等）：按宽度等比缩放，上下居中
        this.layoutMode = 'narrow';
        this.scale = this.w / 1920.0;
        this.virtualW = this.w;
        this.virtualH = 1080.0 * this.scale;
        this.extraW = 0;
        this.halfExtraW = 0;
        this.extraH = Math.max(0, this.h - this.virtualH);
        this.halfExtraH = this.extraH * 0.5;
        this.safePad = 0;
        this.handExtraSpan = 0;
        this.isNonStandard = true;
        this.is195 = false;
    }
}

Frame.prototype.getMat = function () {
    if (!this.cv) return null;
    if (!this._mat && this.image && this.image.getMat) {
        this._mat = this.image.getMat(); // CV_8UC4 RGBA，零拷贝！
    }
    return this._mat;
};

/** 将 16:9 归一化 X 坐标按锚点区域映射到当前帧像素 X（仅 wide 模式下启用三区锚点） */
Frame.prototype._mapX = function (nx, ny, anchorCenterX) {
    if (this.layoutMode === '16:9' || this.layoutMode === 'narrow') {
        return nx * this.virtualW;
    }
    if (this.layoutMode === 'center16x9') {
        return this.halfExtraW + nx * this.virtualW;
    }
    // wide 模式（全面屏）：
    // 1) 底部手牌区整体靠左安全区排布（ny >= 0.74 且 cx < 0.76）
    // 2) 左侧栏/左按钮（cx < 0.22）靠左安全区
    // 3) 右侧栏/右按钮/自己武将区（cx > 0.78）靠右安全区
    // 4) 中央区（确定/取消/判定/倒计时/MVP/结算按钮/敌将）按屏幕水平居中
    var cx = (anchorCenterX !== undefined) ? anchorCenterX : nx;
    // 实机 3200×1440(20:9) 测量规律：
    // 1) 底部手牌区 -> 靠左安全区
    // 2) 右上角 battle_plus/菜单 (ny<=0.14 && cx>0.86) 与右下角己方武将/技能 (ny>=0.65 && cx>0.76) -> 靠右安全区
    // 3) 其余全部（极略/选牌/确定取消/判定/列表页/详情页/结算页）-> 居中 16:9！
    if ((ny >= 0.74 && cx < 0.36) || (ny >= 0.82 && cx < 0.76) || (cx < 0.16 && ny >= 0.16 && ny <= 0.68)) {
        return this.safePad + nx * this.virtualW;
    }
    if ((ny <= 0.14 && cx > 0.86) || (ny >= 0.72 && cx > 0.76) || (ny >= 0.65 && cx > 0.84) || (cx > 0.84 && ny >= 0.16 && ny <= 0.68)) {
        return (this.w - this.safePad) - (1.0 - nx) * this.virtualW;
    }
    // 顶部一排敌方武将位（如 6~8 人局的 2/4 号位：杨修 cx=0.286、界马超 cx=0.718）在宽屏上沿安全区宽度等比展开，cx=0.50 仍严格居中
    if (ny >= 0.14 && ny <= 0.29 && (cx < 0.42 || cx > 0.58) && cx >= 0.16 && cx <= 0.84) {
        return this.safePad + nx * (this.w - 2 * this.safePad);
    }
    return this.halfExtraW + nx * this.virtualW;
};

Frame.prototype._mapY = function (ny) {
    if (this.layoutMode === 'narrow') {
        return this.halfExtraH + ny * this.virtualH;
    }
    return ny * this.virtualH;
};

Frame.prototype.point = function (p) {
    var x = Math.min(Math.max(0, Math.round(this._mapX(p[0], p[1], p[0]))), this.w - 1);
    var y = Math.min(Math.max(0, Math.round(this._mapY(p[1]))), this.h - 1);
    return [x, y];
};

Frame.prototype.screenPoint = function (p) {
    var q = this.point(p);
    return [q[0] + this.rect[0], q[1] + this.rect[1]];
};

Frame.prototype.box = function (r) {
    if (this.layoutMode === '16:9') {
        return [
            Math.max(0, Math.floor(r[0] * this.w)),
            Math.max(0, Math.floor(r[1] * this.h)),
            Math.min(this.w, Math.ceil(r[2] * this.w)),
            Math.min(this.h, Math.ceil(r[3] * this.h))
        ];
    }
    var cx = (r[0] + r[2]) * 0.5;
    var cy = (r[1] + r[3]) * 0.5;
    var bw = Math.max(1, Math.round((r[2] - r[0]) * this.virtualW));
    var bh = Math.max(1, Math.round((r[3] - r[1]) * this.virtualH));
    // 全面屏下底部手牌槽位（含第 4~10 槽 cx>=0.36 且 cy<0.82 的抬起/就绪/点数框与 min_brightness 槽位检查）直接贴左安全区，仅排除严格居中（cx≈0.50）的弹窗确认/结算返回按钮
    var isWideHandBox = (this.layoutMode === 'wide' &&
        r[1] >= 0.724 && r[3] <= 0.990 && r[0] >= 0.05 && r[2] <= 0.78 &&
        (r[2] - r[0]) <= 0.102 && (r[3] - r[1]) >= 0.042 &&
        !(Math.abs(cx - 0.50) <= 0.012 && r[0] >= 0.435 && r[2] <= 0.565 && r[3] <= 0.816));
    var x1 = isWideHandBox ? Math.floor(this.safePad + r[0] * this.virtualW) : Math.floor(this._mapX(r[0], cy, cx));
    var y1 = Math.floor(this._mapY(r[1]));
    var x2 = x1 + bw;
    var y2 = y1 + bh;
    return [
        Math.max(0, Math.min(this.w - 1, x1)),
        Math.max(0, Math.min(this.h - 1, y1)),
        Math.max(1, Math.min(this.w, x2)),
        Math.max(1, Math.min(this.h, y2))
    ];
};

Frame.prototype.regionCenter = function (r) {
    return [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2];
};

/** OpenCV C++ 极速模板 L1 距离（/765，~0.22ms/次；非 16:9 全面屏/平板自动启用局部滑窗搜图兜底） */
Frame.prototype.cvTemplateL1 = function (region, tplMat, tw, th, maxDist, searchOpts) {
    var cv = this.cv;
    var mat = this.getMat();
    if (!cv || !mat) return null;
    var b = this.box(region);
    var origB0 = b[0], origB1 = b[1];
    var sx = Math.max(0, b[0] + this.rect[0]);
    var sy = Math.max(0, b[1] + this.rect[1]);
    var rw = Math.max(1, Math.min(b[2] - b[0], mat.cols() - sx));
    var rh = Math.max(1, Math.min(b[3] - b[1], mat.rows() - sy));
    var sub = new cv.Mat(mat, new cv.Rect(sx, sy, rw, rh));
    var dist = 1.0;
    try {
        var target = sub;
        if (rw !== tw || rh !== th) {
            cv.Imgproc.resize(sub, cv.resizeBuf, new cv.Size(tw, th), 0, 0, cv.Imgproc.INTER_LINEAR);
            target = cv.resizeBuf;
        }
        cv.Core.absdiff(target, tplMat, cv.diffBuf);
        var m = cv.Core.mean(cv.diffBuf);
        dist = (m.val[0] + m.val[1] + m.val[2]) / 765.0;
    } finally {
        sub.release();
    }

    // 仅在非 16:9 设备（全面屏/平板）且原位未命中（dist > maxDist）时，才启用局部滑窗定位；
    // 原位已达标时严禁再大范围滑窗，彻底杜绝同牌互跳（S446/S368）与选项按钮跳偏（S411/S571）！
    var searchGate = (maxDist !== undefined && maxDist > 0) ? maxDist : 0.025;
    // 20:9 中央选项按钮区（如谦冲/英魂）与窄手牌角标区（如 S159 35x59 / S188 35x46 点数）：原位勉强达标时复核灰度结构相关性 NCC，杜绝空桌面与错点数误命中！
    var isOrigCenterBtnChk = (tw >= 60 && th >= 24 && region[1] >= 0.58 && region[3] <= 0.72 &&
        (region[0] + region[2]) * 0.5 >= 0.20 && (region[0] + region[2]) * 0.5 <= 0.80);
    var isOrigHandChk = (this.layoutMode === 'wide' && tw >= 24 && th >= 24 &&
        region[1] >= 0.724 && region[3] <= 0.990 && region[2] <= 0.78 && (region[2] - region[0]) <= 0.11);
    var isOrigNarrowRankChk = (isOrigHandChk && tw <= 56 && th <= 64);
    if (this.isNonStandard && dist <= searchGate &&
        ((isOrigNarrowRankChk && dist >= 0.045) ||
         ((isOrigCenterBtnChk || isOrigHandChk) && dist >= 0.085 && searchGate >= 0.10))) {
        var subChk = new cv.Mat(mat, new cv.Rect(sx, sy, rw, rh));
        var gF0 = new cv.Mat(), gT0 = new cv.Mat(), r0 = new cv.Mat();
        var mS0 = new org.opencv.core.MatOfDouble(), sS0 = new org.opencv.core.MatOfDouble();
        try {
            var tChk0 = subChk;
            if (rw !== tw || rh !== th) {
                cv.Imgproc.resize(subChk, cv.resizeBuf, new cv.Size(tw, th), 0, 0, cv.Imgproc.INTER_LINEAR);
                tChk0 = cv.resizeBuf;
            }
            cv.Imgproc.cvtColor(tplMat, gT0, cv.Imgproc.COLOR_RGBA2GRAY);
            cv.Core.meanStdDev(gT0, mS0, sS0);
            if (sS0.toArray()[0] >= 14.0) {
                cv.Imgproc.cvtColor(tChk0, gF0, cv.Imgproc.COLOR_RGBA2GRAY);
                cv.Imgproc.matchTemplate(gF0, gT0, r0, cv.Imgproc.TM_CCOEFF_NORMED);
                var minOrigNcc = isOrigNarrowRankChk ? 0.90 : (isOrigHandChk ? 0.55 : 0.45);
                if (r0.get(0, 0)[0] < minOrigNcc) dist = 1.0;
            }
        } catch (eChk0) {
        } finally {
            sS0.release(); mS0.release(); r0.release(); gT0.release(); gF0.release(); subChk.release();
        }
    }
    // 20:9 下窄手牌点数角标（tw<=56, th<=64，如 S188 35x46）跳过 ±90px 局部搜图，直接交由全手牌带全局最大 NCC 的 card_inner 精准定位，杜绝 12 张牌时局部窗错中邻牌（如 ♦5 误中 ♦3 ncc=0.856 而错失全局 ♦5 ncc=0.957）！
    if (this.isNonStandard && dist > searchGate && !isOrigNarrowRankChk && rw >= 8 && rh >= 8 && rw <= 1500 && rh <= 600) {
        // 严格限定单张手牌槽位区域（y 覆盖 0.724..0.990 且宽度 <=0.11），仅排除严格居中（cx≈0.50）的确认/结算按钮
        var cxMid = (region[0] + region[2]) * 0.5;
        var isHandZone = (this.layoutMode === 'wide' && region[1] >= 0.724 && region[3] <= 0.990 && region[2] <= 0.78 && (region[2] - region[0]) <= 0.11 && !(Math.abs(cxMid - 0.50) <= 0.012 && region[0] >= 0.435 && region[2] <= 0.565 && region[3] <= 0.816));
        // 严格区分抬起态（RAISED_ROWS<=0.744）与平放态（FLAT_ROWS>=0.7565）：界限 0.752 避免把 0.7574 平放牌误当抬起牌（S278）
        var isRaisedHandZone = (isHandZone && region[1] <= 0.752);
        var isCenterBtnZone = (this.layoutMode === 'wide' && region[1] >= 0.58 && region[3] <= 0.72 && cxMid >= 0.20 && cxMid <= 0.80);
        var isPickerEmptySlot = !!(searchOpts && searchOpts.isEmptySlot && this.layoutMode === 'wide' && region[1] >= 0.18 && region[3] <= 0.74);
        // 选牌面板空槽模板（如 g71_lion_slot_empty / g174_empty_first_slot）：严禁 ±352px 大范围滑窗串到相邻空槽触发假 skip_if！
        // 仅核对居中原位、居中-95/1920（旧4槽）、居中-46/1920（5槽宽面板）三处精确槽位
        if (isPickerEmptySlot) {
            var emptyOffs = [0, -95 / 1920, -46 / 1920];
            for (var eoi = 0; eoi < emptyOffs.length; eoi++) {
                var ex1 = Math.max(this.rect[0], Math.min(this.rect[0] + this.w - rw, Math.round(this.halfExtraW + (region[0] + emptyOffs[eoi]) * this.virtualW) + this.rect[0]));
                var subE = new cv.Mat(mat, new cv.Rect(ex1, sy, rw, rh));
                try {
                    var tE = subE;
                    if (rw !== tw || rh !== th) {
                        cv.Imgproc.resize(subE, cv.resizeBuf, new cv.Size(tw, th), 0, 0, cv.Imgproc.INTER_LINEAR);
                        tE = cv.resizeBuf;
                    }
                    cv.Core.absdiff(tE, tplMat, cv.diffBuf);
                    var mE = cv.Core.mean(cv.diffBuf);
                    var dE = (mE.val[0] + mE.val[1] + mE.val[2]) / 765.0;
                    if (dE < dist) {
                        dist = dE;
                        b = [ex1 - this.rect[0], sy - this.rect[1], ex1 - this.rect[0] + rw, sy - this.rect[1] + rh];
                    }
                } finally {
                    subE.release();
                }
            }
            return { dist: dist, box: b, shiftDx: b[0] - origB0, shiftDy: b[1] - origB1 };
        }
        var isSideSeatEdgeStrip = (tw <= 56 && th >= 80 && (cxMid <= 0.21 || cxMid >= 0.79));
        var isPickerZone = (this.layoutMode === 'wide' && !isHandZone && !isCenterBtnZone && !isSideSeatEdgeStrip && region[1] >= 0.20 && region[3] <= 0.72 && cxMid >= 0.08 && cxMid <= 0.85);
        // 搜图大框定位器（如顺手/过拆面板 region 远大于模板本体尺寸 tw*scale × th*scale）：必须按等比模板尺寸 (expTw, expTh) 搜图；
        // 注意排除 900p 等比采集模板（宽高同比例放大 ~1.20x、宽高比一致，如 ext571~578），此类模板应保持匹配窗口 (rw, rh)！
        var expTw = Math.max(1, Math.round(tw * this.scale));
        var expTh = Math.max(1, Math.round(th * this.scale));
        var rScaleW = rw / Math.max(1, expTw);
        var rScaleH = rh / Math.max(1, expTh);
        var sameAspect = Math.abs(rScaleW - rScaleH) <= 0.08;
        var isSearchRegion = (!sameAspect && (rScaleW > 1.12 || rScaleH > 1.12)) || (rScaleW > 1.32 || rScaleH > 1.32);
        var matchW = isSearchRegion ? expTw : rw;
        var matchH = isSearchRegion ? expTh : rh;
        // 精细化水平搜索半径：单张手牌限 ±90*scale，居中按钮行限 ±64*scale，选牌面板区限 ±160*scale（杜绝 S78 顺手牵羊卡片向左滑 305px 误中吕布立绘！）
        var padX = (this.layoutMode === 'wide')
            ? (isHandZone ? Math.round((region[0] < 0.36 ? 48 : 90) * this.scale)
                : (isCenterBtnZone ? Math.round(64 * this.scale)
                    : (isPickerZone ? Math.round(160 * this.scale) : Math.max(24, Math.round(this.extraW * 0.55)))))
            : Math.max(12, Math.round(24 * this.scale));
        // 手牌区非对称垂直搜索：
        // - 抬起态（region[1]<=0.752）：向下严格锁死 0px，杜绝 skip_if 中抬起态误中平放牌；
        // - 平放态（isHandZone && !isRaisedHandZone）：向上限 8*scale（< 抬起高度 24px），杜绝平放模板上移误中已抬起牌（S270/S302/S382）！
        var padYTop = isHandZone
            ? (isRaisedHandZone ? Math.max(12, Math.round(20 * this.scale)) : Math.max(6, Math.round(8 * this.scale)))
            : ((this.layoutMode === 'narrow') ? Math.max(20, Math.round(this.extraH * 0.25)) : Math.max(28, Math.round(38 * this.scale)));
        var padYBot = isRaisedHandZone
            ? 0
            : (isHandZone ? Math.max(6, Math.round(12 * this.scale)) : padYTop);
        // 19.5:9 专属分支：1080p 宽屏手牌垂直/宽槽位偏差略大，仅在 is195 下适度放宽搜图窗，零影响 16:9/20:9
        if (this.is195 && isHandZone) {
            padX = Math.round((region[0] < 0.36 ? 60 : 210) * this.scale);
            padYTop = isRaisedHandZone ? Math.max(24, Math.round(28 * this.scale)) : Math.max(14, Math.round(16 * this.scale));
            padYBot = isRaisedHandZone ? 0 : Math.max(18, Math.round(20 * this.scale));
        }
        var rx1 = Math.max(this.rect[0], sx - padX);
        var ry1 = Math.max(this.rect[1], sy - padYTop);
        var rx2 = Math.min(this.rect[0] + this.w, sx + rw + padX);
        var ry2 = Math.min(this.rect[1] + this.h, sy + rh + padYBot);
        // 全面屏选牌面板（含 cx<0.16 贴左锚区的第 1 槽，无论搜图大框或 900p 等比模板）：确保搜索窗口覆盖居中 16:9 区域（xCenter ± 160*scale）
        if (this.layoutMode === 'wide' && region[1] >= 0.16 && region[3] <= 0.78 && (isSearchRegion || (region[0] + region[2]) * 0.5 < 0.22)) {
            var cx1P = Math.round(this.halfExtraW + region[0] * this.virtualW) + this.rect[0];
            var cx2P = Math.round(this.halfExtraW + region[2] * this.virtualW) + this.rect[0];
            var pExtra = Math.round(160 * this.scale);
            if (isPickerZone && (region[0] + region[2]) * 0.5 >= 0.16) {
                rx1 = Math.max(this.rect[0], cx1P - pExtra);
                rx2 = Math.min(this.rect[0] + this.w, cx2P + pExtra);
            } else {
                rx1 = Math.max(this.rect[0], Math.min(rx1, cx1P - pExtra));
                rx2 = Math.min(this.rect[0] + this.w, Math.max(rx2, cx2P + pExtra));
            }
        }
        // 全面屏右下双列技能按钮（如韩当「解烦」cx∈0.62..0.78, y>=0.76，被划入 LEFT_SAFE 但实际靠右安全区）及多手牌末槽：向右覆盖至 RIGHT_SAFE
        if (this.layoutMode === 'wide' && region[1] >= 0.76 && region[0] >= 0.62 && region[2] <= 0.88) {
            var rSafeX = Math.round((this.w - this.safePad) - (1.0 - region[0]) * this.virtualW) + this.rect[0];
            rx2 = Math.min(this.rect[0] + this.w, Math.max(rx2, rSafeX + rw + Math.round(60 * this.scale)));
        }
        var sw2 = rx2 - rx1;
        var sh2 = ry2 - ry1;
        if (sw2 > matchW + 2 && sh2 >= matchH) {
            var roi = new cv.Mat(mat, new cv.Rect(rx1, ry1, sw2, sh2));
            try {
                var tplUse = tplMat;
                if (matchW !== tw || matchH !== th) {
                    cv.Imgproc.resize(tplMat, cv.searchTplBuf, new cv.Size(matchW, matchH), 0, 0, cv.Imgproc.INTER_LINEAR);
                    tplUse = cv.searchTplBuf;
                }
                cv.Imgproc.matchTemplate(roi, tplUse, cv.matchResBuf, cv.Imgproc.TM_SQDIFF_NORMED);
                var mm = cv.Core.minMaxLoc(cv.matchResBuf);
                var bx = rx1 + Math.round(mm.minLoc.x);
                var by = ry1 + Math.round(mm.minLoc.y);
                var cand = new cv.Mat(mat, new cv.Rect(bx, by, matchW, matchH));
                try {
                    var cTarget = cand;
                    if (matchW !== tw || matchH !== th) {
                        cv.Imgproc.resize(cand, cv.resizeBuf, new cv.Size(tw, th), 0, 0, cv.Imgproc.INTER_LINEAR);
                        cTarget = cv.resizeBuf;
                    }
                    cv.Core.absdiff(cTarget, tplMat, cv.diffBuf);
                    var m2 = cv.Core.mean(cv.diffBuf);
                    var d2 = (m2.val[0] + m2.val[1] + m2.val[2]) / 765.0;
                    var acceptSearch = (d2 < dist);
                    // 20:9 局部搜图边缘命中（d2>=0.06）复核灰度结构相关 NCC，杜绝棕色选项按钮误中空桌面及手牌跨槽误中相邻牌（S352 借刀/铁索、S369 方块9/10杀）！
                    if (acceptSearch && d2 <= searchGate && (d2 >= 0.06 || (isHandZone && tw <= 56 && th <= 64 && d2 >= 0.045)) && tw >= 24 && th >= 24) {
                        var gFS = new cv.Mat(), gTS = new cv.Mat(), rS = new cv.Mat();
                        var mSS = new org.opencv.core.MatOfDouble(), sSS = new org.opencv.core.MatOfDouble();
                        try {
                            cv.Imgproc.cvtColor(tplMat, gTS, cv.Imgproc.COLOR_RGBA2GRAY);
                            cv.Core.meanStdDev(gTS, mSS, sSS);
                            if (sSS.toArray()[0] >= 14.0) {
                                cv.Imgproc.cvtColor(cTarget, gFS, cv.Imgproc.COLOR_RGBA2GRAY);
                                cv.Imgproc.matchTemplate(gFS, gTS, rS, cv.Imgproc.TM_CCOEFF_NORMED);
                                var minNccS = (isHandZone && tw <= 56 && th <= 64) ? 0.85 : (isHandZone ? 0.74 : (isCenterBtnZone ? 0.62 : 0.56));
                                if (rS.get(0, 0)[0] < minNccS) {
                                    acceptSearch = false;
                                } else if (isHandZone && tw >= 60 && th >= 30) {
                                    // 手牌额外核对左侧 30% 点数+花色区相关性，防同牌名不同点数（如 ♦9杀 vs ♦10杀）误中
                                    var rkW = Math.max(18, Math.min(44, Math.floor(tw * 0.30)));
                                    var gFRk = new cv.Mat(gFS, new cv.Rect(0, 0, rkW, th));
                                    var gTRk = new cv.Mat(gTS, new cv.Rect(0, 0, rkW, th));
                                    var rRk = new cv.Mat();
                                    try {
                                        cv.Imgproc.matchTemplate(gFRk, gTRk, rRk, cv.Imgproc.TM_CCOEFF_NORMED);
                                        if (rRk.get(0, 0)[0] < 0.68) acceptSearch = false;
                                    } finally {
                                        rRk.release(); gTRk.release(); gFRk.release();
                                    }
                                }
                            }
                        } catch (eNccS) {
                        } finally {
                            sSS.release(); mSS.release(); rS.release(); gTS.release(); gFS.release();
                        }
                    }
                    if (acceptSearch) {
                        dist = d2;
                        b = [bx - this.rect[0], by - this.rect[1], bx - this.rect[0] + matchW, by - this.rect[1] + matchH];
                    }
                } finally {
                    cand.release();
                }
            } catch (eSearch) {
            } finally {
                roi.release();
            }
        }
    }

    return { dist: dist, box: b, shiftDx: b[0] - origB0, shiftDy: b[1] - origB1 };
};

/** OpenCV C++ 极速区域亮度（0~1，~0.08ms） */
Frame.prototype.cvBrightness = function (region) {
    var cv = this.cv;
    var mat = this.getMat();
    if (!cv || !mat) return null;
    var b = this.box(region);
    var origB0 = b[0], origB1 = b[1];
    var sx = Math.max(0, b[0] + this.rect[0]);
    var sy = Math.max(0, b[1] + this.rect[1]);
    var rw = Math.max(1, Math.min(b[2] - b[0], mat.cols() - sx));
    var rh = Math.max(1, Math.min(b[3] - b[1], mat.rows() - sy));
    var sub = new cv.Mat(mat, new cv.Rect(sx, sy, rw, rh));
    try {
        var m = cv.Core.mean(sub); // RGBA
        return (0.299 * m.val[0] + 0.587 * m.val[1] + 0.114 * m.val[2]) / 255.0;
    } finally {
        sub.release();
    }
};

/** 计算手牌区在当前屏幕上的等比裁剪框（16:9 基准 x=120..1580, y=780..1075） */
Frame.prototype._handCropRect = function () {
    var bx0 = 120, by0 = 780, bw = 1460 + Math.round(this.handExtraSpan || 0), bh = 295;
    if (this.layoutMode === '16:9' && this.w === 1920 && this.h === 1080) {
        return { sx: this.rect[0] + bx0, sy: this.rect[1] + by0, sw: bw, sh: bh, bw: bw, bh: bh, exact: true };
    }
    var sx = Math.round(this._mapX(bx0 / 1920.0, 0.85, 0.20)) + this.rect[0];
    var sy = Math.round(this._mapY(by0 / 1080.0)) + this.rect[1];
    var sw = Math.round(bw * this.virtualW / 1920.0);
    var sh = Math.round(bh * this.virtualH / 1080.0);
    sx = Math.max(0, Math.min(this.bmp.getWidth() - 1, sx));
    sy = Math.max(0, Math.min(this.bmp.getHeight() - 1, sy));
    sw = Math.max(1, Math.min(this.bmp.getWidth() - sx, sw));
    sh = Math.max(1, Math.min(this.bmp.getHeight() - sy, sh));
    return { sx: sx, sy: sy, sw: sw, sh: sh, bw: bw, bh: bh, exact: false };
};

/** 将手牌带 1920×1080 基准坐标精确映射为当前屏幕像素坐标（与 _handCropRect 同源，消除 20:9 全面屏多槽位偏移） */
Frame.prototype.handPoint = function (px1920, py1080) {
    var r = this._handCropRect();
    var x = Math.round(r.sx + (px1920 - 120) * (r.sw / r.bw));
    var y = Math.round(r.sy + (py1080 - 780) * (r.sh / r.bh));
    return [
        Math.max(0, Math.min(this.bmp.getWidth() - 1, x)),
        Math.max(0, Math.min(this.bmp.getHeight() - 1, y))
    ];
};

/** 手牌区 1920x1080 基准 Mat（x=120..1580, y=780..1075，供 OpenCV matchTemplate 高速搜索） */
Frame.prototype.getHandMat = function () {
    var cv = this.cv;
    var mat = this.getMat();
    if (!cv || !mat) return null;
    if (this._handMat) return this._handMat;
    var r = this._handCropRect();
    var bw = r.bw, bh = r.bh;
    if (r.exact) {
        this._handMat = new cv.Mat(mat, new cv.Rect(r.sx, r.sy, bw, bh));
        this._handMatOwned = true;
        return this._handMat;
    }
    var sub = new cv.Mat(mat, new cv.Rect(r.sx, r.sy, r.sw, r.sh));
    var dst = new cv.Mat();
    cv.Imgproc.resize(sub, dst, new cv.Size(bw, bh), 0, 0, cv.Imgproc.INTER_LINEAR);
    sub.release();
    this._handMat = dst;
    this._handMatOwned = true;
    return this._handMat;
};

/** 扩展手牌区 1920x1080 基准 Mat（x=120..1580+handExtraSpan, y=740..1075，供非 1080p 屏幕完整复用 card_wide / raised_from_ready / card_inner） */
Frame.prototype.getHandBandFull1080 = function () {
    var cv = this.cv;
    var mat = this.getMat();
    if (!cv || !mat) return null;
    if (this._handBandFullMat) return this._handBandFullMat;
    var bx0 = 120, by0 = 740, bw = 1460 + Math.round(this.handExtraSpan || 0), bh = 335;
    var sx = Math.round(this._mapX(bx0 / 1920.0, 0.85, 0.20)) + this.rect[0];
    var sy = Math.round(this._mapY(by0 / 1080.0)) + this.rect[1];
    var sw = Math.round(bw * this.virtualW / 1920.0);
    var sh = Math.round(bh * this.virtualH / 1080.0);
    sx = Math.max(0, Math.min(mat.cols() - 1, sx));
    sy = Math.max(0, Math.min(mat.rows() - 1, sy));
    sw = Math.max(1, Math.min(mat.cols() - sx, sw));
    sh = Math.max(1, Math.min(mat.rows() - sy, sh));
    var sub = new cv.Mat(mat, new cv.Rect(sx, sy, sw, sh));
    var dst = new cv.Mat();
    cv.Imgproc.resize(sub, dst, new cv.Size(bw, bh), 0, 0, cv.Imgproc.INTER_LINEAR);
    sub.release();
    this._handBandFullMat = dst;
    return this._handBandFullMat;
};

/** 提示条区 1920x1080 基准居中 Mat（y=720..860，供非 1080p 屏幕复用全部 1080p 提示条 NCC/滑窗/你可发动 兜底） */
Frame.prototype.getPromptBand1080 = function () {
    var cv = this.cv;
    var mat = this.getMat();
    if (!cv || !mat) return null;
    if (this._promptBandMat) return this._promptBandMat;
    var y0 = 720, bh = 140;
    var sx = Math.max(0, Math.min(mat.cols() - 1, Math.round(this.halfExtraW) + this.rect[0]));
    var sy = Math.max(0, Math.min(mat.rows() - 1, Math.round(this.halfExtraH + y0 * this.scale) + this.rect[1]));
    var sw = Math.max(1, Math.min(mat.cols() - sx, Math.round(this.virtualW)));
    var sh = Math.max(1, Math.min(mat.rows() - sy, Math.round(bh * this.scale)));
    var sub = new cv.Mat(mat, new cv.Rect(sx, sy, sw, sh));
    var dst = new cv.Mat();
    cv.Imgproc.resize(sub, dst, new cv.Size(1920, bh), 0, 0, cv.Imgproc.INTER_LINEAR);
    sub.release();
    this._promptBandMat = dst;
    return this._promptBandMat;
};

Frame.prototype.readRectPixels = function (x, y, w, h, ownCopy) {
    var sx = Math.max(0, x + this.rect[0]);
    var sy = Math.max(0, y + this.rect[1]);
    var rw = Math.max(1, Math.min(w, this.bmp.getWidth() - sx));
    var rh = Math.max(1, Math.min(h, this.bmp.getHeight() - sy));
    var len = rw * rh;
    var px = ownCopy ? util.java.array('int', len) : getScratchBuf(len);
    this.bmp.getPixels(px, 0, rw, sx, sy, rw, rh);
    return { w: rw, h: rh, px: px };
};

Frame.prototype.readRegionPixels = function (region, ownCopy) {
    var b = this.box(region);
    return this.readRectPixels(b[0], b[1], Math.max(1, b[2] - b[0]), Math.max(1, b[3] - b[1]), ownCopy);
};

Frame.prototype.readRegionScaled = function (region, tw, th) {
    var b = this.box(region);
    var rw = Math.max(1, b[2] - b[0]);
    var rh = Math.max(1, b[3] - b[1]);
    var sx = Math.max(0, b[0] + this.rect[0]);
    var sy = Math.max(0, b[1] + this.rect[1]);
    if (rw === tw && rh === th && sx + tw <= this.bmp.getWidth() && sy + th <= this.bmp.getHeight()) {
        var px = getScratchBuf(tw * th);
        this.bmp.getPixels(px, 0, tw, sx, sy, tw, th);
        return { w: tw, h: th, px: px, box: b };
    }
    var cw = Math.max(1, Math.min(rw, this.bmp.getWidth() - sx));
    var ch = Math.max(1, Math.min(rh, this.bmp.getHeight() - sy));
    var cropped = null, scaled = null;
    try {
        cropped = Bitmap.createBitmap(this.bmp, sx, sy, cw, ch);
        scaled = Bitmap.createScaledBitmap(cropped, tw, th, true);
        var out = getScratchBuf(tw * th);
        scaled.getPixels(out, 0, tw, 0, 0, tw, th);
        return { w: tw, h: th, px: out, box: b };
    } finally {
        if (scaled && scaled !== cropped) try { scaled.recycle(); } catch (e) {}
        if (cropped && cropped !== this.bmp) try { cropped.recycle(); } catch (e) {}
    }
};

Frame.prototype.getHandBand = function () {
    if (this._handBand) return this._handBand;
    var bx0 = 120, by0 = 780;
    var r = this._handCropRect();
    var bw = r.bw, bh = r.bh;
    if (r.exact) {
        var px = util.java.array('int', bw * bh);
        this.bmp.getPixels(px, 0, bw, r.sx, r.sy, bw, bh);
        this._handBand = { x0: bx0, y0: by0, w: bw, h: bh, px: px };
        return this._handBand;
    }
    var cropped = null, scaled = null;
    try {
        cropped = Bitmap.createBitmap(this.bmp, r.sx, r.sy, r.sw, r.sh);
        scaled = Bitmap.createScaledBitmap(cropped, bw, bh, true);
        var px2 = util.java.array('int', bw * bh);
        scaled.getPixels(px2, 0, bw, 0, 0, bw, bh);
        this._handBand = { x0: bx0, y0: by0, w: bw, h: bh, px: px2 };
        return this._handBand;
    } finally {
        if (scaled && scaled !== cropped) try { scaled.recycle(); } catch (e) {}
        if (cropped && cropped !== this.bmp) try { cropped.recycle(); } catch (e) {}
    }
};

Frame.prototype.recycle = function () {
    if (this._recycled) return;
    this._recycled = true;
    this._handBand = null;
    if (this._handMat && this._handMatOwned) {
        try { this._handMat.release(); } catch (e) {}
    }
    this._handMat = null;
    if (this._handBandFullMat) {
        try { this._handBandFullMat.release(); } catch (eHF) {}
    }
    this._handBandFullMat = null;
    if (this._promptBandMat) {
        try { this._promptBandMat.release(); } catch (eP) {}
    }
    this._promptBandMat = null;
    this._mat = null;
    try {
        if (this.image && this.image.recycle) this.image.recycle();
    } catch (e) {}
    this.image = null;
    this.bmp = null;
};

module.exports = { Frame: Frame, initOpenCv: initOpenCv };
