/**
 * 七步杀手机端快速点击录制器 (AutoJS6 免 Root 悬浮窗版)
 *
 * 原理：
 * - 运行后在屏幕左上角显示迷你控制栏，同时开启全屏透明触控采集层；
 * - 每次点击/滑动时：先静默截一张「点击前画面」-> 瞬间隐藏采集层 -> 通过无障碍自动转发你的真实点击/滑动到游戏 -> 恢复采集层；
 * - 无需电脑、无需 Root，打完一关点「保存」即可导出完整坐标 + 截图到 `/sdcard/脚本/七步杀录制/stage_<关号>/`。
 * - 注意：在模拟器上用电脑更推荐 `tools/record_stage.py`（底层 getevent 零延迟）；实机离线时可用本脚本。
 */

"auto";

if (!images.requestScreenCapture(true)) {
    toastLog("请先授予截屏权限！");
    exit();
}

var stageNo = dialogs.rawInput("输入要录制的关卡号（例如 581）", "");
if (!stageNo || !/^\d+$/.test(stageNo.trim())) {
    toastLog("已取消录制");
    exit();
}
stageNo = stageNo.trim();

var ts = new Date();
var pad = function (n) { return (n < 10 ? "0" : "") + n; };
var stamp = "" + ts.getFullYear() + pad(ts.getMonth() + 1) + pad(ts.getDate()) + "_" + pad(ts.getHours()) + pad(ts.getMinutes()) + pad(ts.getSeconds());
var outDir = "/sdcard/脚本/七步杀录制/stage_" + stageNo + "_" + stamp + "/";
files.ensureDir(outDir);

var events = [];
var recording = false;
var busy = false;
var lastTs = Date.now();
var curW = device.width;
var curH = device.height;

// 全屏透明触控采集层（仅在录制中开启）
var cover = floaty.rawWindow(
    <frame id="mask" bg="#01000000" w="*" h="*" />
);
cover.setSize(-1, -1);
cover.setPosition(0, 0);
cover.setTouchable(false);

// 左上角迷你控制栏
var bar = floaty.rawWindow(
    <horizontal bg="#CC181A20" padding="6 4">
        <text id="info" text={"录制#" + stageNo + " | 0步"} textColor="#FFFFFF" textSize="12sp" marginRight="8" layout_gravity="center_vertical" />
        <button id="btnToggle" text="开始" textSize="11sp" w="52" h="30" bg="#22C55E" textColor="#FFFFFF" marginRight="6" />
        <button id="btnSave" text="保存退出" textSize="11sp" w="70" h="30" bg="#EF4444" textColor="#FFFFFF" />
    </horizontal>
);
bar.setPosition(20, 20);

function updateInfo() {
    ui.run(function () {
        bar.info.setText((recording ? "●" : "○") + " #" + stageNo + " | " + events.length + "步");
        bar.btnToggle.setText(recording ? "暂停" : "开始");
    });
}

bar.btnToggle.click(function () {
    recording = !recording;
    cover.setTouchable(recording);
    if (recording) {
        lastTs = Date.now();
        toast("开始录制：直接正常点击游戏即可");
    } else {
        toast("已暂停录制");
    }
    updateInfo();
});

bar.btnSave.click(function () {
    recording = false;
    cover.setTouchable(false);
    threads.start(function () {
        try {
            var fin = images.captureScreen();
            if (fin) {
                curW = fin.getWidth();
                curH = fin.getHeight();
                images.save(fin, outDir + "final.png");
                fin.recycle();
            }
        } catch (e) {}
        var payload = {
            stage: Number(stageNo),
            width: curW,
            height: curH,
            step_count: events.length,
            events: events
        };
        files.write(outDir + "events.json", JSON.stringify(payload, null, 2));
        toastLog("已保存 " + events.length + " 步到:\n" + outDir);
        sleep(500);
        ui.run(function () {
            cover.close();
            bar.close();
        });
        exit();
    });
});

var downX = 0, downY = 0, downAt = 0;
cover.mask.setOnTouchListener(function (view, ev) {
    if (!recording || busy) return true;
    var action = ev.getAction();
    if (action === ev.ACTION_DOWN) {
        downX = Math.round(ev.getRawX());
        downY = Math.round(ev.getRawY());
        downAt = Date.now();
        return true;
    }
    if (action === ev.ACTION_UP) {
        var upX = Math.round(ev.getRawX());
        var upY = Math.round(ev.getRawY());
        var upAt = Date.now();
        busy = true;
        threads.start(function () {
            try {
                var idx = events.length + 1;
                var frameName = "step_" + (idx < 10 ? "0" : "") + idx + "_before.png";
                var img = images.captureScreen();
                if (img) {
                    curW = img.getWidth();
                    curH = img.getHeight();
                    images.save(img, outDir + frameName);
                    img.recycle();
                }
                var dist = Math.hypot(upX - downX, upY - downY);
                var isSwipe = dist >= Math.max(35, curW * 0.025);
                var dur = Math.max(80, Math.min(800, upAt - downAt));

                // 瞬间隐藏采集层 -> 转发真实手势 -> 恢复采集层
                cover.setTouchable(false);
                sleep(35);
                if (isSwipe) {
                    swipe(downX, downY, upX, upY, dur);
                } else {
                    click(downX, downY);
                }
                sleep(40);
                if (recording) cover.setTouchable(true);

                var rec = {
                    step: idx,
                    type: isSwipe ? "swipe" : "tap",
                    x: downX,
                    y: downY,
                    nx: Number((downX / curW).toFixed(6)),
                    ny: Number((downY / curH).toFixed(6)),
                    dt_prev_ms: downAt - lastTs,
                    duration_ms: dur,
                    before_frame: frameName
                };
                if (isSwipe) {
                    rec.end_x = upX;
                    rec.end_y = upY;
                    rec.end_nx = Number((upX / curW).toFixed(6));
                    rec.end_ny = Number((upY / curH).toFixed(6));
                }
                events.push(rec);
                lastTs = Date.now();
                updateInfo();
            } catch (e) {
                console.error("录制步骤异常:", e);
                if (recording) cover.setTouchable(true);
            } finally {
                busy = false;
            }
        });
        return true;
    }
    return true;
});

setInterval(function () {}, 1000);
