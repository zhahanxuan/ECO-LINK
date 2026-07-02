"""
数据模拟器 —— 无硬件时代替 ESP32
作用：在你还没拿到 ESP32/MPU6050 时，先假装成设备往后端发数据，
     让你可以把整套软件(后端+界面)完整跑起来、调试、演示。

【重要】判断逻辑写在这里，代表"设备端本地判断"。
将来换成真 ESP32 时，把 detect() 这段逻辑用 C++/MicroPython 写进设备，
后端和界面一行都不用改。

运行：python simulator.py   (先确保 main.py 已启动)
"""
import time
import random
import requests

API = "http://localhost:8000/upload"

# ===== 设备本地判断逻辑 (将来搬到 ESP32) =====
fall_counter = 0
FALL_HOLD = 8      # 连续 N 帧姿态异常才判定摔倒，用于"去误报"(低头/扭头不算)
BRAKE_TH = -2.0    # 急刹阈值(初始值)，真机上要用实测数据重新标定
NIGHT_TH = 50      # 夜间光照阈值


def detect(ax, roll, light):
    """返回本帧事件：normal / brake / fall / night"""
    global fall_counter
    if abs(roll) > 60:
        fall_counter += 1
    else:
        fall_counter = 0

    if fall_counter >= FALL_HOLD:
        return "fall"
    if ax < BRAKE_TH:
        return "brake"
    if light < NIGHT_TH:
        return "night"
    return "normal"


# ===== 生成一帧模拟传感器数据 =====
def gen(phase):
    j = lambda a: random.uniform(-a, a)  # 小抖动
    if phase == "normal":   # 正常骑行
        return (j(0.8), j(0.6), 9.8 + j(0.4), j(8), j(8), 300 + j(50))
    if phase == "brake":    # 急刹：前后向出现大负加速度
        return (-3.0 + j(0.5), j(0.6), 9.8 + j(0.4), j(8), j(8), 300 + j(50))
    if phase == "night":    # 夜间：光照很低
        return (j(0.8), j(0.6), 9.8 + j(0.4), j(8), j(8), 20 + j(10))
    if phase == "fall":     # 摔倒：横滚角大、持续
        return (j(1.0), j(1.0), 3 + j(2), 75 + j(10), j(20), 300 + j(50))
    return (0, 0, 9.8, 0, 0, 300)


# 脚本化时间线： (场景, 持续帧数)  —— 循环播放，方便演示各种事件
TIMELINE = [
    ("normal", 40), ("brake", 5), ("normal", 30), ("night", 40),
    ("normal", 20), ("fall", 15), ("normal", 30),
]

print("模拟器启动，向后端发送数据...  (Ctrl+C 停止)")
try:
    while True:
        for phase, n in TIMELINE:
            for _ in range(n):
                ax, ay, az, roll, pitch, light = gen(phase)
                event = detect(ax, roll, light)   # ← 设备本地判断
                payload = {
                    "device_id": "sim-01",
                    "ax": ax, "ay": ay, "az": az,
                    "roll": roll, "pitch": pitch, "light": light,
                    "event": event,
                }
                try:
                    requests.post(API, json=payload, timeout=1)
                except Exception as e:
                    print("发送失败(后端没开?):", e)
                print(f"{phase:>7} -> {event:>7}   ax={ax:5.1f}  roll={roll:5.1f}  light={light:5.0f}")
                time.sleep(0.1)   # 10Hz
except KeyboardInterrupt:
    print("\n模拟器已停止。")
