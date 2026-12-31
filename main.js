"ui";
// -*- coding: utf-8 -*-
// 七步杀助手 - 乱来版 (AutoJS6 · V2.1.0 · 全 578 关预编译 + 一键自动刷未通关 + 自动跳过死关 104/332 + 自动领破局犒赏)

var dev = require('./engine/device.js');
var replay = require('./engine/replay.js');
var nav = require('./engine/navigator.js');
var DataStore = require('./engine/data.js').DataStore;
var initOpenCv = require('./engine/frame.js').initOpenCv;

var store = storages.create('qibusha_autojs6_v2');
var dataStore = new DataStore();
var logDir = files.cwd() + '/logs/';
files.ensureDir(logDir);

var cfg = {
    intervalMs: store.get('intervalMs', 40),
    distBoost: store.get('distBoost', 0.0),
    maxRetries: store.get('maxRetries_v2', 0),
    skipOnFail: store.get('skipOnFail', true),
    autoClaimReward: store.get('autoClaimReward', true),
    startFromOne: store.get('startFromOne', false),
    startStageNo: store.get('startStageNo', 1),
    skipStagesText: store.get('skipStagesText', '104,332'),
    tempSkippedStagesText: store.get('tempSkippedStages', ''),
    screenMode: store.get('screenMode', 'auto'),
    gameRect: null
};

function parseSkipStages(txt) {
    var out = [];
    String(txt || '').split(/[,，\s]+/).forEach(function (part) {
        var n = parseInt(part, 10);
        if (!isNaN(n) && n >= 1 && n <= 578 && out.indexOf(n) < 0) out.push(n);
    });
    return out;
}

function saveCfg() {
    store.put('intervalMs', cfg.intervalMs);
    store.put('distBoost', cfg.distBoost);
    store.put('maxRetries_v2', cfg.maxRetries);
    store.put('skipOnFail', cfg.skipOnFail);
    store.put('autoClaimReward', cfg.autoClaimReward);
    store.put('startFromOne', cfg.startFromOne);
    store.put('startStageNo', cfg.startStageNo);
    store.put('skipStagesText', cfg.skipStagesText);
    store.put('tempSkippedStages', cfg.tempSkippedStagesText);
    store.put('screenMode', cfg.screenMode);
}
dev.setScreenMode(cfg.screenMode);

var floatWin = null;
var floatStatusWin = null;
var failGuideWin = null;
var workThread = null;
var stopFlag = false;
var captureReady = false;
var templateCache = {};

ui.layout(
    <vertical bg="#0F172A" w="*" h="*">
        <ScrollView layout_weight="1" w="*">
            <vertical padding="18 16">
                {/* 顶部标题区 */}
                <vertical bg="#1E293B" padding="16 14" margin="0 0 0 12">
                    <horizontal gravity="center_vertical">
                        <text text="七步杀助手 · 乱来版" textColor="#38BDF8" textSize="22sp" textStyle="bold" layout_weight="1" />
                        <text text="V1.0.0" textColor="#0F172A" bg="#38BDF8" textSize="11sp" textStyle="bold" padding="8 3" />
                    </horizontal>
                    <text text="全关卡自动挑战 · 自动领取破局犒赏" textColor="#94A3B8" textSize="12sp" margin="0 6 0 0" />
                    <text text="开启下方权限后点击「打开悬浮控制条」，进入七步杀关卡列表或战斗页点「启动」即可自动通关。" textColor="#CBD5E1" textSize="12sp" margin="0 6 0 0" />
                    <text id="tvCvWarn" text="⚠ 未检测到图像识别组件（OpenCV），打包应用时请勾选 OpenCV 库，否则识图与多分辨率适配将失效。" textColor="#FCA5A5" bg="#450A0A" textSize="12sp" padding="10 8" margin="0 8 0 0" visibility="gone" />
                </vertical>

                {/* 权限指引区 */}
                <vertical bg="#1E293B" padding="14 12" margin="0 0 0 12">
                    <text text="一、运行权限检查" textColor="#E2E8F0" textSize="15sp" textStyle="bold" margin="0 0 8 0" />

                    <horizontal gravity="center_vertical" padding="8 8" bg="#0F172A" margin="0 0 0 8">
                        <vertical layout_weight="1">
                            <text text="无障碍辅助服务" textColor="#F8FAFC" textSize="14sp" textStyle="bold" />
                            <text id="tvAccStatus" text="检测中..." textColor="#FBBF24" textSize="12sp" margin="0 2 0 0" />
                        </vertical>
                        <button id="btnAcc" text="去开启" textColor="#0F172A" bg="#38BDF8" textSize="12sp" w="84" h="38" />
                    </horizontal>

                    <horizontal gravity="center_vertical" padding="8 8" bg="#0F172A" margin="0 0 0 8">
                        <vertical layout_weight="1">
                            <text text="悬浮窗权限" textColor="#F8FAFC" textSize="14sp" textStyle="bold" />
                            <text id="tvFloatStatus" text="检测中..." textColor="#FBBF24" textSize="12sp" margin="0 2 0 0" />
                        </vertical>
                        <button id="btnFloat" text="去开启" textColor="#0F172A" bg="#38BDF8" textSize="12sp" w="84" h="38" />
                    </horizontal>

                    <horizontal gravity="center_vertical" padding="8 8" bg="#0F172A">
                        <vertical layout_weight="1">
                            <text text="截屏权限" textColor="#F8FAFC" textSize="14sp" textStyle="bold" />
                            <text id="tvCapStatus" text="未授权（建议先完成授权，再切入游戏）" textColor="#FBBF24" textSize="12sp" margin="0 2 0 0" />
                        </vertical>
                        <button id="btnCap" text="去授权" textColor="#0F172A" bg="#38BDF8" textSize="12sp" w="84" h="38" />
                    </horizontal>
                </vertical>

                {/* 核心功能区 */}
                <vertical bg="#1E293B" padding="14 12" margin="0 0 0 12">
                    <text text="二、一键通关控制" textColor="#E2E8F0" textSize="15sp" textStyle="bold" margin="0 0 8 0" />
                    <button id="btnLaunchFloat" text="打开悬浮控制条" textColor="#0F172A" bg="#22C55E" textStyle="bold" textSize="15sp" w="*" h="46" margin="0 0 0 8" />
                    <button id="btnSettings" text="运行设置" textColor="#E2E8F0" bg="#334155" textSize="13sp" w="*" h="42" />
                    <text id="tvSkipInfo" text="当前跳过关号：104,332 · 自动领破局犒赏：开启" textColor="#94A3B8" textSize="11sp" margin="0 6 0 0" />
                </vertical>

                {/* 推广区 */}
                <vertical bg="#1E293B" padding="14 12">
                    <text text="三、资源与交流" textColor="#E2E8F0" textSize="15sp" textStyle="bold" margin="0 0 6 0" />
                    <text text="程序免费分享学习使用，如遇新版活动关卡变动或无法通关的死关，欢迎反馈。" textColor="#94A3B8" textSize="12sp" margin="0 0 10 0" />
                    <horizontal w="*">
                        <button id="btnWangpan" text="网盘资源站点" textColor="#0F172A" bg="#F59E0B" textStyle="bold" textSize="13sp" layout_weight="1" h="44" margin="0 0 6 0" />
                        <button id="btnWechat" text="关注公众号弄倭乱来" textColor="#FFFFFF" bg="#10B981" textStyle="bold" textSize="13sp" layout_weight="1" h="44" margin="6 0 0 0" />
                    </horizontal>
                </vertical>
            </vertical>
        </ScrollView>
    </vertical>
);

function hasFloatyPerm() {
    try {
        if (typeof floaty.checkPermission === 'function') return !!floaty.checkPermission();
        return android.provider.Settings.canDrawOverlays(context);
    } catch (e) {
        return false;
    }
}

function refreshStatus() {
    ui.run(function () {
        var accOn = !!auto.service;
        ui.tvAccStatus.setText(accOn ? '已开启 ✓' : '未开启（点击右侧按钮前往开启）');
        ui.tvAccStatus.setTextColor(colors.parseColor(accOn ? '#4ADE80' : '#F87171'));
        ui.btnAcc.setText(accOn ? '已开启' : '去开启');

        var flOn = hasFloatyPerm();
        ui.tvFloatStatus.setText(flOn ? '已开启 ✓' : '未开启（点击右侧按钮前往授权）');
        ui.tvFloatStatus.setTextColor(colors.parseColor(flOn ? '#4ADE80' : '#F87171'));
        ui.btnFloat.setText(flOn ? '已开启' : '去开启');

        ui.tvCapStatus.setText(captureReady ? '已授权 ✓' : '未授权（点右侧按钮在前台提前授权）');
        ui.tvCapStatus.setTextColor(colors.parseColor(captureReady ? '#4ADE80' : '#FBBF24'));
        ui.btnCap.setText(captureReady ? '已授权' : '去授权');

        var cvOk = false;
        try { cvOk = !!initOpenCv(); } catch (eCv) {}
        ui.tvCvWarn.setVisibility(cvOk ? android.view.View.GONE : android.view.View.VISIBLE);

        var tempList = parseSkipStages(cfg.tempSkippedStagesText);
        ui.tvSkipInfo.setText(
            '模式：' + (cfg.startFromOne ? ('从第' + cfg.startStageNo + '关顺序跑（含已通关）') : '仅刷未通关') +
            ' · 自动重打：' + cfg.maxRetries + '次' +
            '\n死关跳过：' + (cfg.skipStagesText || '无') +
            ' · 失败暂跳(' + tempList.length + '/7)：' + (tempList.length ? tempList.join(',') : '无') +
            ' · 破局犒赏：' + (cfg.autoClaimReward ? '开' : '关')
        );
    });
}

ui.emitter.on('resume', refreshStatus);
refreshStatus();

ui.btnAcc.click(function () {
    try {
        app.startActivity({ action: 'android.settings.ACCESSIBILITY_SETTINGS' });
        toast('请在列表中找到「七步杀助手-乱来版」并开启无障碍服务');
    } catch (e) {
        toast('请手动前往系统设置 -> 无障碍 开启本应用');
    }
});

ui.btnFloat.click(function () {
    try {
        if (typeof floaty.requestPermission === 'function') {
            floaty.requestPermission();
        } else {
            var intent = new android.content.Intent(
                android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                android.net.Uri.parse('package:' + context.getPackageName())
            );
            app.startActivity(intent);
        }
        toast('请允许「显示在其他应用上层 / 悬浮窗」权限');
    } catch (e) {
        toast('请手动前往应用权限设置开启悬浮窗权限');
    }
});

var capRequesting = false;
function requestCaptureForeground(onDone) {
    if (captureReady) {
        if (onDone) onDone(true);
        return;
    }
    if (capRequesting) {
        toast('正在申请截屏权限，请在系统弹窗中点击允许');
        return;
    }
    capRequesting = true;
    toast('正在申请截屏权限，请在弹窗中点「立即开始/允许」');
    threads.start(function () {
        try {
            dev.ensureCapture(true);
            captureReady = true;
            refreshStatus();
            toast('截屏权限已授权 ✓');
            if (onDone) onDone(true);
        } catch (e) {
            console.error('申请截屏权限失败:', e);
            toast('截屏授权未完成：' + (e.message || e));
            if (onDone) onDone(false);
        } finally {
            capRequesting = false;
        }
    });
}

ui.btnCap.click(function () {
    requestCaptureForeground(null);
});

ui.btnWangpan.click(function () {
    setClip('https://wangpan.594169.xyz');
    toast('已复制网盘资源站点：https://wangpan.594169.xyz');
});

ui.btnWechat.click(function () {
    setClip('弄倭乱来');
    toast('已复制公众号名称：弄倭乱来');
});

function showSettingsDialog() {
    threads.start(function () {
        var tempList = parseSkipStages(cfg.tempSkippedStagesText);
        var idx = dialogs.select('七步杀设置 (V1.0.0 · 全578关)', [
            '运行模式：' + (cfg.startFromOne ? ('从第' + cfg.startStageNo + '关开始顺序跑（含已通关测试）') : '仅自动刷未通关（默认）'),
            '死关跳过列表：' + (cfg.skipStagesText || '无'),
            '失败暂时跳过关卡（' + tempList.length + '/7关，满7停）：' + (tempList.length ? tempList.join(',') : '空') + '（清理/编辑）',
            '通关后自动领取破局犒赏：' + (cfg.autoClaimReward ? '开启' : '关闭'),
            '单关失败自动重打：' + cfg.maxRetries + ' 次（默认 0）',
            '重打仍失败时：' + (cfg.skipOnFail ? '记入暂跳并继续下一关' : '立即停止等待处理'),
            '识图检测频率(间隔)：' + cfg.intervalMs + ' ms（越小越快）',
            '画面容差补偿：+' + cfg.distBoost.toFixed(3),
            '屏幕分辨率适配：' + (cfg.screenMode === 'center16x9' ? '16:9居中裁切' : (cfg.screenMode === 'stretch' ? '铺满拉伸' : '自动适配(推荐)')),
            '单关调试（手动指定关号立即执行）'
        ]);
        if (idx === 0) {
            var rm = dialogs.select('选择运行模式', [
                '仅自动刷未通关关卡（默认）',
                '从第 1 关开始顺序跑（含已通关，测试兼容性用）',
                '从指定关号开始顺序跑（当前第 ' + cfg.startStageNo + ' 关）'
            ]);
            if (rm === 0) {
                cfg.startFromOne = false;
                saveCfg();
                refreshStatus();
                toast('已切换：仅自动刷未通关关卡');
            } else if (rm === 1) {
                cfg.startFromOne = true;
                cfg.startStageNo = 1;
                saveCfg();
                refreshStatus();
                toast('已切换：从第 1 关开始顺序跑（含已通关）');
            } else if (rm === 2) {
                var sn = dialogs.rawInput('输入顺序测试起始关号 (1~578)', String(cfg.startStageNo));
                if (sn !== null && !isNaN(parseInt(sn, 10))) {
                    cfg.startFromOne = true;
                    cfg.startStageNo = Math.max(1, Math.min(578, parseInt(sn, 10)));
                    saveCfg();
                    refreshStatus();
                    toast('已切换：从第 ' + cfg.startStageNo + ' 关开始顺序跑');
                }
            }
        } else if (idx === 1) {
            var st = dialogs.rawInput('输入永久跳过的死关关号（逗号分隔，默认 104,332）', cfg.skipStagesText);
            if (st !== null) {
                cfg.skipStagesText = st.trim();
                saveCfg();
                refreshStatus();
                toast('已保存死关跳过：' + (cfg.skipStagesText || '无'));
            }
        } else if (idx === 2) {
            var act = dialogs.select('失败暂时跳过关卡管理（当前 ' + tempList.length + ' 关，达到 7 关自动停止）', [
                '清空全部失败暂时跳过关卡',
                '手动编辑失败暂时跳过关号'
            ]);
            if (act === 0) {
                cfg.tempSkippedStagesText = '';
                saveCfg();
                refreshStatus();
                toast('已清空失败暂时跳过关卡');
            } else if (act === 1) {
                var ts = dialogs.rawInput('编辑失败暂时跳过关号（逗号分隔，留空即清理）', cfg.tempSkippedStagesText);
                if (ts !== null) {
                    cfg.tempSkippedStagesText = parseSkipStages(ts).join(',');
                    saveCfg();
                    refreshStatus();
                    toast('已更新失败暂跳：' + (cfg.tempSkippedStagesText || '空'));
                }
            }
        } else if (idx === 3) {
            cfg.autoClaimReward = !cfg.autoClaimReward;
            saveCfg();
            refreshStatus();
            toast('自动领取破局犒赏：' + (cfg.autoClaimReward ? '开启' : '关闭'));
        } else if (idx === 4) {
            var r = dialogs.rawInput('单关超时/失败时自动重打次数 (0~5，默认 0)', String(cfg.maxRetries));
            if (r !== null && !isNaN(parseInt(r, 10))) {
                cfg.maxRetries = Math.max(0, Math.min(5, parseInt(r, 10)));
                saveCfg();
                refreshStatus();
                toast('已保存重打次数：' + cfg.maxRetries);
            }
        } else if (idx === 5) {
            cfg.skipOnFail = !cfg.skipOnFail;
            saveCfg();
            toast('失败策略：' + (cfg.skipOnFail ? '记入暂跳并继续下一关' : '立即停止'));
        } else if (idx === 6) {
            var iv = dialogs.rawInput('每帧截屏识别间隔 ms（20极速 / 40均衡 / 80省电）', String(cfg.intervalMs));
            if (iv !== null && !isNaN(parseInt(iv, 10))) {
                cfg.intervalMs = Math.max(10, Math.min(200, parseInt(iv, 10)));
                saveCfg();
                toast('已保存检测间隔：' + cfg.intervalMs + 'ms');
            }
        } else if (idx === 7) {
            var db = dialogs.rawInput('模板匹配宽松补偿（默认 0；压缩/色差时填 0.01~0.02）', String(cfg.distBoost));
            if (db !== null && !isNaN(parseFloat(db))) {
                cfg.distBoost = Math.max(0, Math.min(0.05, parseFloat(db)));
                saveCfg();
                toast('已保存容差补偿：+' + cfg.distBoost.toFixed(3));
            }
        } else if (idx === 8) {
            var modes = ['auto', 'center16x9', 'stretch'];
            var labels = ['自动适配（推荐：支持 16:9 / 全面屏 18:9~21:9 / 平板）', '强制 16:9 居中裁切（适合带左右黑边机型）', '铺满全屏拉伸（旧版兼容）'];
            var mIdx = dialogs.select('选择屏幕分辨率适配模式', labels);
            if (mIdx >= 0) {
                cfg.screenMode = modes[mIdx];
                dev.setScreenMode(cfg.screenMode);
                saveCfg();
                toast('已切换屏幕适配：' + labels[mIdx].split('（')[0]);
            }
        } else if (idx === 9) {
            var sno = dialogs.rawInput('输入要单关调试的关号 (1~578，需已进入该关战斗)', '33');
            if (sno !== null && !isNaN(parseInt(sno, 10))) {
                var n = Math.max(1, Math.min(578, parseInt(sno, 10)));
                openFloatController();
                startSingleStage(n);
            }
        }
    });
}

ui.btnSettings.click(showSettingsDialog);

function closeFailGuidePopup() {
    if (!failGuideWin) return;
    try { failGuideWin.close(); } catch (e) {}
    failGuideWin = null;
}

function showTooManyFailedPopup(failedList) {
    var list = Array.isArray(failedList) ? failedList : parseSkipStages(cfg.tempSkippedStagesText);
    var stageStr = list.length ? list.join(', ') : '无';
    var guideText =
        '当前已累计跳过失败关卡（' + list.length + ' 关）：' + stageStr + '\n\n' +
        '1. 中间如果有失败关卡会自动跳过。遇到达到 7 关停止时，可以在「运行设置」里清理失败关卡（或直接点下方「清空暂跳」），然后把运行模式改为「从指定关号开始顺序跑」继续往后跑。\n\n' +
        '2. 最后仍遇到问题的剩余关卡，可以复制关号反馈给我，我来修复。\n\n' +
        '3. 说明：第一个版本大概会有十几关可能过不了；如果前面三四关就连续过不了，基本都是分辨率、背景或游戏内配置问题，建议优先排查画面设置或使用 MuMu 模拟器（1920×1080）。';

    try {
        closeFailGuidePopup();
        failGuideWin = floaty.rawWindow(
            <vertical bg="#F20F172A" padding="16 14" w="*" h="wrap_content">
                <vertical bg="#1E293B" padding="16 14" w="*">
                    <text id="tvGuideTitle" text="⚠ 失败关卡已达 7 关 · 已自动停止" textColor="#FBBF24" textSize="16sp" textStyle="bold" margin="0 0 0 8" />
                    <ScrollView w="*" h="wrap_content">
                        <text id="tvGuideBody" text="" textColor="#E2E8F0" textSize="13sp" lineSpacingExtra="3dp" />
                    </ScrollView>
                    <horizontal w="*" margin="0 12 0 0">
                        <button id="btnGuideClear" text="清空暂跳" textColor="#0F172A" bg="#22C55E" textStyle="bold" textSize="13sp" layout_weight="1" h="40" margin="0 0 6 0" />
                        <button id="btnGuideCopy" text="复制关号" textColor="#0F172A" bg="#F59E0B" textStyle="bold" textSize="13sp" layout_weight="1" h="40" margin="3 0 3 0" />
                        <button id="btnGuideClose" text="我知道了" textColor="#F8FAFC" bg="#334155" textStyle="bold" textSize="13sp" layout_weight="1" h="40" margin="6 0 0 0" />
                    </horizontal>
                </vertical>
            </vertical>
        );
        ui.post(function () {
            if (!failGuideWin) return;
            try {
                failGuideWin.tvGuideTitle.setText('⚠ 失败关卡已达 ' + list.length + ' 关 · 已自动停止');
                failGuideWin.tvGuideBody.setText(guideText);
                var dm = context.getResources().getDisplayMetrics();
                var curW = dm ? dm.widthPixels : device.width;
                var curH = dm ? dm.heightPixels : device.height;
                var popW = Math.min(Math.round(curW * 0.78), Math.round(curH * 1.15));
                if (popW < 420) popW = Math.round(curW * 0.90);
                try { failGuideWin.setSize(popW, -2); } catch (eSz) {}
                ui.post(function () {
                    if (!failGuideWin) return;
                    try {
                        var vh = failGuideWin.getHeight();
                        if (!vh || vh <= 0) vh = Math.round(curH * 0.55);
                        var px = Math.max(0, Math.round((curW - popW) * 0.5));
                        var py = Math.max(12, Math.round((curH - vh) * 0.5));
                        failGuideWin.setPosition(px, py);
                    } catch (ePos) {}
                }, 60);
                failGuideWin.btnGuideClear.click(function () {
                    cfg.tempSkippedStagesText = '';
                    saveCfg();
                    refreshStatus();
                    toast('已清空失败暂时跳过关卡');
                    closeFailGuidePopup();
                });
                failGuideWin.btnGuideCopy.click(function () {
                    setClip('七步杀失败关卡(' + list.length + '关)：' + stageStr);
                    toast('已复制失败关号：' + stageStr);
                });
                failGuideWin.btnGuideClose.click(function () {
                    closeFailGuidePopup();
                });
            } catch (eBind) {
                console.error('失败指引弹窗绑定异常:', eBind);
            }
        }, 50);
    } catch (ePop) {
        console.error('悬浮指引弹窗失败，降级 dialogs.alert:', ePop);
        try {
            dialogs.alert('失败关卡已达 ' + list.length + ' 关 · 已自动停止', guideText);
        } catch (eDlg) {}
    }
}

function setRunningUI(on) {
    if (!floatWin) return;
    ui.run(function () {
        if (!floatWin || !floatWin.btnToggle) return;
        floatWin.btnToggle.setText(on ? '停止' : '启动');
        floatWin.btnToggle.setBackgroundColor(colors.parseColor(on ? '#DDF87171' : '#DD38BDF8'));
    });
}

function setHud(statusText, perfText) {
    if (!floatStatusWin) return;
    ui.run(function () {
        if (!floatStatusWin || !floatStatusWin.tvTopStatus) return;
        var msg = String(statusText || '');
        if (perfText) msg += ' | ' + String(perfText);
        floatStatusWin.tvTopStatus.setText(msg || '七步杀 · 就绪');
    });
}

function startAllUnfinished() {
    if (workThread && workThread.isAlive()) return;
    stopFlag = false;
    setRunningUI(true);
    workThread = threads.start(function () {
        try {
            dev.keepScreenOn();
            if (!captureReady) {
                setHud('请求截屏', '请点击允许');
                var capHintDone = false;
                threads.start(function () {
                    sleep(8000);
                    if (!capHintDone && !captureReady) {
                        toast('若未弹出截屏授权窗，请切回本应用主界面点「截屏权限 -> 去授权」');
                        setHud('请回主界面', '先授权截屏');
                    }
                });
                dev.ensureCapture(true);
                capHintDone = true;
                captureReady = true;
                refreshStatus();
            }
            var res = nav.runAllUnfinished({
                dataStore: dataStore,
                dev: dev,
                gameRect: cfg.gameRect,
                intervalMs: cfg.intervalMs,
                distBoost: cfg.distBoost,
                maxRetries: cfg.maxRetries,
                skipOnFail: cfg.skipOnFail,
                startFromStage: cfg.startFromOne ? cfg.startStageNo : 0,
                skipStages: parseSkipStages(cfg.skipStagesText),
                tempSkippedStages: parseSkipStages(cfg.tempSkippedStagesText),
                maxTempSkipped: 7,
                onTempSkip: function (stageNo, list) {
                    cfg.tempSkippedStagesText = list.join(',');
                    saveCfg();
                    refreshStatus();
                },
                autoClaimReward: cfg.autoClaimReward,
                templateCache: templateCache,
                shouldStop: function () { return stopFlag; },
                onStatus: function (st, pf) { setHud(st, pf); },
                onLog: function (m) { console.log('[七步杀] ' + m); }
            });

            var reportPath = logDir + 'auto_run_' + Date.now() + '.json';
            files.write(reportPath, JSON.stringify(res, null, 2));
            var st = res.stats || { cleared: 0, failed: 0 };
            if (res.reason === 'too_many_failed') {
                var warnMsg = res.message || nav.TOO_MANY_FAILED_MSG;
                var failedList = (res.tempSkippedStages && res.tempSkippedStages.length) ? res.tempSkippedStages : parseSkipStages(cfg.tempSkippedStagesText);
                setHud(warnMsg, failedList.length + '关');
                toast(warnMsg);
                showTooManyFailedPopup(failedList);
            } else if (res.reason === 'only_skipped_left') {
                var remStr = (res.remainingSkipped && res.remainingSkipped.length) ? res.remainingSkipped.join(',') : '';
                setHud('已全部完成', remStr ? ('余跳过:' + remStr) : ('通' + st.cleared + ' 败' + st.failed));
                toast('已全部完成！未通关列表仅剩已跳过关卡' + (remStr ? ('（' + remStr + '）') : '') + '，共通过 ' + st.cleared + ' 关');
            } else {
                setHud(res.reason === 'all_cleared' ? '全部通关' : '已结束', '通' + st.cleared + ' 败' + st.failed);
                toast('运行结束：共通过 ' + st.cleared + ' 关，失败 ' + st.failed + ' 关');
            }
        } catch (e) {
            console.error('[error] ' + (e.message || e));
            toast('停止: ' + (e.message || e));
            setHud('已停止', String(e.message || e).substring(0, 12));
        } finally {
            setRunningUI(false);
        }
    });
}

function startSingleStage(stageNo) {
    if (workThread && workThread.isAlive()) return;
    stopFlag = false;
    setRunningUI(true);
    workThread = threads.start(function () {
        try {
            dev.keepScreenOn();
            if (!captureReady) {
                dev.ensureCapture(true);
                captureReady = true;
            }
            var stage = dataStore.loadStage(stageNo);
            var locators = dataStore.mergeLocators(stage);
            var ctx = {
                locators: locators,
                uiDir: dataStore.uiDir,
                templates: templateCache,
                distBoost: cfg.distBoost,
                assumeCountdown: false
            };
            setHud('#' + stageNo + ' 运行', (stage.title || '').substring(0, 6));
            var summary = replay.runStage({
                stage: stage,
                locators: locators,
                ctx: ctx,
                screenOf: function () { return dev.makeFrame(cfg.gameRect); },
                device: { click: dev.tap, swipe: dev.drag },
                intervalMs: cfg.intervalMs,
                shouldStop: function () { return stopFlag; },
                onEvent: function (ev) {
                    if (ev.type === 'tap' || ev.type === 'ready') {
                        setHud('#' + stageNo + ' ' + (ev.index + 1) + '/' + stage.actions.length,
                            (ev.avgEvalMs || 0).toFixed(0) + 'ms');
                    }
                }
            });
            files.write(logDir + 'stage_' + stageNo + '.json', JSON.stringify(summary, null, 2));
            setHud('#' + stageNo + ' ' + summary.outcome, (summary.totalMs / 1000).toFixed(1) + 's');
            toast('第' + stageNo + '关完成(' + summary.outcome + ') ' + (summary.totalMs / 1000).toFixed(1) + 's');
        } catch (e) {
            console.error(e);
            toast('停止: ' + (e.message || e));
            setHud('异常', '');
        } finally {
            setRunningUI(false);
        }
    });
}

function stopRun() {
    stopFlag = true;
    setRunningUI(false);
    setHud('停止中', '');
}

function openFloatController() {
    if (!auto.service) {
        toast('请先开启「无障碍辅助服务」');
        return;
    }
    if (!hasFloatyPerm()) {
        toast('请先开启「悬浮窗权限」');
        return;
    }
    if (floatWin) {
        toast('悬浮控制条已打开，请切到游戏页面点「一键开始」');
        return;
    }

    // 在子线程先在前台申请截屏权限，再创建 floaty.window（避免切到游戏后台后被 Android 拦截截屏授权弹窗导致卡死）
    threads.start(function () {
        try {
            if (!captureReady) {
                toast('正在申请截屏权限，请在系统弹窗中点击「立即开始/允许」...');
                dev.ensureCapture(true);
                captureReady = true;
                refreshStatus();
            }
            floatStatusWin = floaty.rawWindow(
                <frame bg="#00000000" w="*" h="wrap_content">
                    <text id="tvTopStatus" text="七步杀 · 就绪" textSize="11sp" textColor="#E2E8F0" bg="#BB0F172A" padding="12 4" gravity="center" w="*" maxLines="2" ellipsize="end" />
                </frame>
            );
            floatWin = floaty.window(
                <frame bg="#00000000" w="wrap_content" h="wrap_content">
                    <text id="btnToggle" text="启动" textSize="13sp" textStyle="bold" textColor="#0F172A" bg="#DD38BDF8" gravity="center" padding="14 7" singleLine="true" />
                </frame>
            );

            ui.post(function () {
                if (!floatWin) return;
                try {
                    var _sw = Math.max(device.width, device.height);
                    var _sh = Math.min(device.width, device.height);
                    try { floatWin.setSize(-2, -2); } catch (eSize) {}
                    // 默认停靠左侧中部，避开左上角关号与底部手牌/宝箱区
                    try { floatWin.setPosition(Math.round(_sw * 0.015), Math.round(_sh * 0.42)); } catch (ePos) {}
                    if (floatStatusWin) {
                        var statusW = Math.round(_sw * 0.62);
                        var statusX = Math.round((_sw - statusW) * 0.5);
                        try { floatStatusWin.setTouchable(false); } catch (eT) {}
                        try { floatStatusWin.setSize(statusW, -2); } catch (eS2) {}
                        try { floatStatusWin.setPosition(statusX, 4); } catch (eP2) {}
                    }

                    (function bindSingleToggleButton(fw, btn) {
                        var dx = 0, dy = 0, wx = 0, wy = 0, moved = false;
                        btn.setOnTouchListener(function (v, ev) {
                            var act = ev.getAction();
                            if (act === ev.ACTION_DOWN) {
                                dx = ev.getRawX(); dy = ev.getRawY();
                                wx = fw.getX(); wy = fw.getY();
                                moved = false;
                            } else if (act === ev.ACTION_MOVE) {
                                var mx = ev.getRawX() - dx;
                                var my = ev.getRawY() - dy;
                                if (Math.abs(mx) > 12 || Math.abs(my) > 12) moved = true;
                                if (moved) {
                                    fw.setPosition(Math.round(wx + mx), Math.round(wy + my));
                                }
                            } else if (act === ev.ACTION_UP) {
                                if (!moved) {
                                    if (workThread && workThread.isAlive()) stopRun();
                                    else startAllUnfinished();
                                }
                            }
                            return true;
                        });
                    })(floatWin, floatWin.btnToggle);
                } catch (eInit) {
                    console.error('悬浮按钮初始化异常:', eInit);
                }
            }, 80);

            toast('悬浮按钮已开启（点击切换启动/停止，按住可拖动）');
        } catch (eWin) {
            floatWin = null;
            console.error('创建悬浮窗失败:', eWin);
            toast('创建悬浮窗失败: ' + eWin);
        }
    });
}

ui.btnLaunchFloat.click(openFloatController);
