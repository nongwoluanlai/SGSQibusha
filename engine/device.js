// -*- coding: utf-8 -*-
// device.js —— AutoJS6 设备层：截屏 / 点击 / 滑动 / 亮屏

var Frame = require('./frame.js').Frame;

function isCaptureReady() {
    try {
        var probe = images.captureScreen();
        if (probe) {
            try { probe.recycle(); } catch (e0) {}
            return true;
        }
    } catch (e) {}
    return false;
}

function ensureCapture(landscape) {
    if (isCaptureReady()) return true;
    var mode = landscape !== undefined ? !!landscape : true;
    var ok = false;
    if (typeof images !== 'undefined' && typeof images.requestScreenCapture === 'function') {
        ok = !!images.requestScreenCapture(mode);
    } else {
        ok = !!requestScreenCapture(mode);
    }
    if (!ok) {
        throw new Error('截屏权限申请失败（请在应用主界面点击允许）');
    }
    sleep(250);
    return true;
}

function captureScreen() {
    var img = images.captureScreen();
    if (!img) throw new Error('images.captureScreen() 返回空');
    return img;
}

var _screenMode = 'auto';
function setScreenMode(mode) {
    _screenMode = mode || 'auto';
}

function makeFrame(gameRect) {
    return new Frame(captureScreen(), gameRect || null, _screenMode);
}

function tap(x, y) {
    // press(x, y, 22) 在手游里比 click() 更稳定且响应极快
    press(Math.round(x), Math.round(y), 55);
    return true;
}

function drag(x1, y1, x2, y2, ms) {
    var dx = x2 - x1, dy = y2 - y1;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var dur = Math.max(60, Math.round(ms || 300));
    // 手游端长距离拖牌（>=320px，如拖手牌至顶部敌将 ~800px）300ms 过快易退化为单击选牌，按距离平滑拉长至 420~620ms
    if (dist >= 320) {
        var minDur = Math.min(620, Math.max(420, Math.round(dist * 0.72)));
        if (dur < minDur) dur = minDur;
    }
    swipe(
        Math.round(x1), Math.round(y1),
        Math.round(x2), Math.round(y2),
        dur
    );
    return true;
}

function keepScreenOn() {
    try { device.keepScreenOn(3600 * 1000); } catch (e) {}
}

module.exports = {
    isCaptureReady: isCaptureReady,
    ensureCapture: ensureCapture,
    captureScreen: captureScreen,
    setScreenMode: setScreenMode,
    makeFrame: makeFrame,
    tap: tap,
    drag: drag,
    keepScreenOn: keepScreenOn
};
