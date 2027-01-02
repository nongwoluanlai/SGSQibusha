#!/usr/bin/env python3
"""
七步杀快速关卡点击 + 截图录制器 (PC / ADB 版)

特点：
- 直接监听 Android 底层触摸事件 (`adb shell getevent -lt`)，完全不影响手动操作手感（零延迟、无遮挡）。
- 后台线程持续滚动缓冲最新屏幕画面，每次手指按下瞬间自动定格「点击前画面」(`step_XX_before.png`)，并记录精确像素坐标、16:9 归一化坐标 `(nx, ny)`、手势类型 (`tap` / `swipe`) 和间隔耗时。
- 通关后按 Ctrl+C 自动保存最后画面 (`final.png`)、`events.json` 和可读摘要 `summary.txt`。

用法示例：
  python tools/record_stage.py 581
  python tools/record_stage.py 581 --serial 127.0.0.1:16448
  python tools/record_stage.py 581 --serial 127.0.0.1:16448 --out recordings
  python tools/record_stage.py 581 --annotate   # 额外生成带红色准星的核对图
"""

import argparse
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from datetime import datetime


def adb_cmd(serial, *args):
    cmd = ["adb"]
    if serial:
        cmd += ["-s", serial]
    cmd += list(args)
    return cmd


def adb_out(serial, *args, timeout=15):
    return subprocess.check_output(adb_cmd(serial, *args), stderr=subprocess.STDOUT, timeout=timeout)


def detect_screen_info(serial):
    """Detect current display size (W, H) and surface rotation (0/1/2/3)."""
    size_txt = adb_out(serial, "shell", "wm", "size").decode("utf-8", "replace")
    m_all = re.findall(r"(\d+)\s*x\s*(\d+)", size_txt)
    if not m_all:
        raise RuntimeError(f"无法读取屏幕分辨率: {size_txt}")
    # Last match is Override size if present, else Physical size
    pw, ph = int(m_all[-1][0]), int(m_all[-1][1])

    rot = 0
    try:
        disp = adb_out(serial, "shell", "dumpsys", "input").decode("utf-8", "replace")
        m_rot = re.search(r"SurfaceOrientation:\s*(\d+)", disp)
        if m_rot:
            rot = int(m_rot.group(1))
    except Exception:
        pass

    # Verify actual screenshot dimensions (most reliable for landscape games!)
    png = adb_out(serial, "exec-out", "screencap", "-p", timeout=15)
    if png[:8] == b"\x89PNG\r\n\x1a\n" and len(png) >= 24:
        w = int.from_bytes(png[16:20], "big")
        h = int.from_bytes(png[20:24], "big")
    else:
        w, h = (max(pw, ph), min(pw, ph)) if rot in (1, 3) else (pw, ph)
    return w, h, pw, ph, rot, png


def detect_touch_device(serial):
    """Parse `getevent -pl` to find the touchscreen device and its ABS_MT_POSITION_X/Y max bounds."""
    txt = adb_out(serial, "shell", "getevent", "-pl").decode("utf-8", "replace")
    cur_dev = None
    devs = {}
    for line in txt.splitlines():
        m_dev = re.match(r"add device \d+:\s*(\S+)", line.strip())
        if m_dev:
            cur_dev = m_dev.group(1)
            devs[cur_dev] = {"max_x": None, "max_y": None, "min_x": 0, "min_y": 0}
            continue
        if not cur_dev:
            continue
        if "ABS_MT_POSITION_X" in line or " 0035 " in line:
            m_min = re.search(r"min\s+(-?\d+)", line)
            m_max = re.search(r"max\s+(-?\d+)", line)
            if m_min:
                devs[cur_dev]["min_x"] = int(m_min.group(1))
            if m_max:
                devs[cur_dev]["max_x"] = int(m_max.group(1))
        elif "ABS_MT_POSITION_Y" in line or " 0036 " in line:
            m_min = re.search(r"min\s+(-?\d+)", line)
            m_max = re.search(r"max\s+(-?\d+)", line)
            if m_min:
                devs[cur_dev]["min_y"] = int(m_min.group(1))
            if m_max:
                devs[cur_dev]["max_y"] = int(m_max.group(1))

    for d, info in devs.items():
        if info["max_x"] and info["max_y"]:
            return d, info
    raise RuntimeError("未检测到支持多点触控的输入设备 (ABS_MT_POSITION_X/Y)")


def raw_to_screen(rx, ry, axis, w, h, pw, ph, rot):
    """Map raw touchscreen coordinates to current display pixel coordinates (w x h)."""
    dx = max(1, axis["max_x"] - axis["min_x"])
    dy = max(1, axis["max_y"] - axis["min_y"])
    ux = max(0.0, min(1.0, (rx - axis["min_x"]) / dx))
    uy = max(0.0, min(1.0, (ry - axis["min_y"]) / dy))

    # Portrait panel rotated to landscape
    panel_is_portrait = ph > pw
    screen_is_landscape = w > h
    if panel_is_portrait and screen_is_landscape:
        if rot == 1:  # 90 deg CCW
            sx = uy * w
            sy = (1.0 - ux) * h
        elif rot == 3:  # 270 deg CCW
            sx = (1.0 - uy) * w
            sy = ux * h
        else:
            sx = ux * w
            sy = uy * h
    else:
        sx = ux * w
        sy = uy * h
    return int(round(sx)), int(round(sy))


class FrameBuffer:
    """Background screencap poller so touch-down freezes a zero-lag pre-tap frame."""

    def __init__(self, serial, initial_png, interval=0.35):
        self.serial = serial
        self.interval = interval
        self._lock = threading.Lock()
        self._latest = initial_png
        self._ts = time.time()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, daemon=True)

    def start(self):
        self._thread.start()

    def stop(self):
        self._stop.set()

    def _loop(self):
        while not self._stop.is_set():
            t0 = time.time()
            try:
                png = adb_out(self.serial, "exec-out", "screencap", "-p", timeout=10)
                if png[:8] == b"\x89PNG\r\n\x1a\n":
                    with self._lock:
                        self._latest = png
                        self._ts = time.time()
            except Exception:
                pass
            dt = time.time() - t0
            if dt < self.interval:
                self._stop.wait(self.interval - dt)

    def snapshot(self):
        with self._lock:
            return self._latest, self._ts


def maybe_annotate(png_path, out_path, x1, y1, x2=None, y2=None):
    try:
        from PIL import Image, ImageDraw
        im = Image.open(png_path).convert("RGB")
        draw = ImageDraw.Draw(im)
        r = max(12, im.width // 90)
        draw.ellipse((x1 - r, y1 - r, x1 + r, y1 + r), outline=(255, 40, 40), width=4)
        draw.line((x1 - r * 1.6, y1, x1 + r * 1.6, y1), fill=(255, 40, 40), width=3)
        draw.line((x1, y1 - r * 1.6, x1, y1 + r * 1.6), fill=(255, 40, 40), width=3)
        if x2 is not None and y2 is not None and (abs(x2 - x1) + abs(y2 - y1)) > 20:
            draw.line((x1, y1, x2, y2), fill=(255, 220, 40), width=5)
            draw.ellipse((x2 - r, y2 - r, x2 + r, y2 + r), outline=(40, 220, 255), width=4)
        im.save(out_path)
    except Exception:
        pass


def main():
    ap = argparse.ArgumentParser(description="七步杀快速关卡点击 + 截图录制器 (ADB)")
    ap.add_argument("stage", type=int, help="关卡号，例如 581")
    ap.add_argument("--serial", "-s", default="", help="ADB 设备序列号，例如 127.0.0.1:16448")
    ap.add_argument("--out", "-o", default="recordings", help="输出根目录 (默认 recordings)")
    ap.add_argument("--interval", type=float, default=0.35, help="后台预抓帧间隔秒数 (默认 0.35)")
    ap.add_argument("--annotate", action="store_true", help="额外生成带红点标注的核对图")
    args = ap.parse_args()

    if args.serial and ":" in args.serial:
        subprocess.run(["adb", "connect", args.serial], capture_output=True)

    w, h, pw, ph, rot, init_png = detect_screen_info(args.serial)
    touch_dev, axis = detect_touch_device(args.serial)

    ts_tag = datetime.now().strftime("%Y%m%d_%H%M%S")
    stage_dir = os.path.abspath(os.path.join(args.out, f"stage_{args.stage}_{ts_tag}"))
    os.makedirs(stage_dir, exist_ok=True)
    with open(os.path.join(stage_dir, "00_start.png"), "wb") as f:
        f.write(init_png)

    print("=" * 64)
    print(f"七步杀关卡录制器已就绪 | 关卡 #{args.stage}")
    print(f"设备: {args.serial or '默认ADB设备'} | 画面: {w}x{h} (rot={rot}) | 触控: {touch_dev}")
    print(f"输出目录: {stage_dir}")
    print("请直接在模拟器/手机上正常打完本关；通关后按 Ctrl+C 结束并保存！")
    print("=" * 64, flush=True)

    fb = FrameBuffer(args.serial, init_png, interval=args.interval)
    fb.start()

    proc = subprocess.Popen(
        adb_cmd(args.serial, "shell", "getevent", "-lt", touch_dev),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
    )

    events = []
    cur_x = None
    cur_y = None
    down = False
    down_time = None
    down_pos = None
    down_frame = None
    last_event_ts = time.time()

    stop_flag = False
    def handle_sig(sig, frame):
        nonlocal stop_flag
        stop_flag = True
        try:
            proc.terminate()
        except Exception:
            pass

    signal.signal(signal.SIGINT, handle_sig)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, handle_sig)

    re_line = re.compile(r"\[\s*([\d.]+)\]\s+(\S+)\s+(\S+)\s+(\S+)")

    try:
        for line in proc.stdout:
            if stop_flag:
                break
            m = re_line.search(line)
            if not m:
                continue
            ev_type, ev_code, ev_val = m.group(2), m.group(3), m.group(4)

            if ev_code == "ABS_MT_POSITION_X":
                cur_x = int(ev_val, 16)
            elif ev_code == "ABS_MT_POSITION_Y":
                cur_y = int(ev_val, 16)
            elif ev_code == "SYN_REPORT" and down and down_pos is None and cur_x is not None and cur_y is not None:
                down_pos = raw_to_screen(cur_x, cur_y, axis, w, h, pw, ph, rot)
            elif ev_code == "ABS_MT_TRACKING_ID":
                val_i = int(ev_val, 16)
                if val_i == 0xFFFFFFFF:
                    ev_code = "BTN_TOUCH"
                    ev_val = "UP"
                elif not down:
                    ev_code = "BTN_TOUCH"
                    ev_val = "DOWN"

            if ev_code == "BTN_TOUCH" and ev_val == "DOWN":
                if not down:
                    down = True
                    down_time = time.time()
                    down_pos = None
                    cur_x = None
                    cur_y = None
                    down_frame, _ = fb.snapshot()
            elif ev_code == "BTN_TOUCH" and ev_val == "UP":
                if down and cur_x is not None and cur_y is not None:
                    up_time = time.time()
                    end_pos = raw_to_screen(cur_x, cur_y, axis, w, h, pw, ph, rot)
                    start_pos = down_pos or end_pos
                    idx = len(events) + 1
                    dt_prev_ms = int((down_time - last_event_ts) * 1000)
                    dur_ms = int((up_time - down_time) * 1000)
                    dist = ((end_pos[0] - start_pos[0]) ** 2 + (end_pos[1] - start_pos[1]) ** 2) ** 0.5
                    kind = "swipe" if dist >= max(35, w * 0.025) else "tap"

                    frame_name = f"step_{idx:02d}_before.png"
                    frame_path = os.path.join(stage_dir, frame_name)
                    if down_frame:
                        with open(frame_path, "wb") as f:
                            f.write(down_frame)
                        if args.annotate:
                            ann_path = os.path.join(stage_dir, f"step_{idx:02d}_mark.png")
                            maybe_annotate(frame_path, ann_path, start_pos[0], start_pos[1], end_pos[0], end_pos[1])

                    ev = {
                        "step": idx,
                        "type": kind,
                        "x": start_pos[0],
                        "y": start_pos[1],
                        "nx": round(start_pos[0] / w, 6),
                        "ny": round(start_pos[1] / h, 6),
                        "dt_prev_ms": dt_prev_ms,
                        "duration_ms": dur_ms,
                        "before_frame": frame_name,
                    }
                    if kind == "swipe":
                        ev["end_x"] = end_pos[0]
                        ev["end_y"] = end_pos[1]
                        ev["end_nx"] = round(end_pos[0] / w, 6)
                        ev["end_ny"] = round(end_pos[1] / h, 6)
                    events.append(ev)
                    last_event_ts = up_time

                    if kind == "tap":
                        print(f"[#{idx:02d}] TAP   ({ev['x']:4d}, {ev['y']:4d})  norm=({ev['nx']:.4f}, {ev['ny']:.4f})  +{dt_prev_ms}ms", flush=True)
                    else:
                        print(f"[#{idx:02d}] SWIPE ({ev['x']:4d},{ev['y']:4d})->({ev['end_x']:4d},{ev['end_y']:4d})  {dur_ms}ms", flush=True)
                down = False
                down_pos = None
                down_frame = None
                cur_x = None
                cur_y = None
    finally:
        fb.stop()
        try:
            proc.terminate()
        except Exception:
            pass

    # Save final screenshot
    try:
        fin_png = adb_out(args.serial, "exec-out", "screencap", "-p", timeout=10)
        with open(os.path.join(stage_dir, "final.png"), "wb") as f:
            f.write(fin_png)
    except Exception:
        pass

    meta = {
        "stage": args.stage,
        "recorded_at": datetime.now().isoformat(),
        "width": w,
        "height": h,
        "aspect": round(w / h, 4),
        "rotation": rot,
        "touch_device": touch_dev,
        "step_count": len(events),
        "events": events,
    }
    json_path = os.path.join(stage_dir, "events.json")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)

    txt_path = os.path.join(stage_dir, "summary.txt")
    with open(txt_path, "w", encoding="utf-8") as f:
        f.write(f"Stage #{args.stage} | {w}x{h} | {len(events)} steps\n")
        for ev in events:
            if ev["type"] == "tap":
                f.write(f"{ev['step']:02d}. TAP   px=({ev['x']},{ev['y']}) norm=({ev['nx']:.4f},{ev['ny']:.4f}) +{ev['dt_prev_ms']}ms  [{ev['before_frame']}]\n")
            else:
                f.write(f"{ev['step']:02d}. SWIPE px=({ev['x']},{ev['y']})->({ev['end_x']},{ev['end_y']}) {ev['duration_ms']}ms  [{ev['before_frame']}]\n")

    print("\n" + "=" * 64)
    print(f"录制完成！共记录 {len(events)} 步操作")
    print(f"请将整个目录发给开发者：{stage_dir}")
    print("=" * 64)


if __name__ == "__main__":
    main()
