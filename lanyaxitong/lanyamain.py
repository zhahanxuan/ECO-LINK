"""
智能骑行系统 V1 —— 后端 (FastAPI)
职责：只做三件事 —— 接收数据 / 存进数据库 / 提供给界面读取
注意：事件判断(急刹/摔倒/夜间)在【设备端】完成后上传，后端只负责记录。
      这样即使断网，设备本地报警照常工作 —— 符合"实时逻辑不出ESP32"的原则。
运行：uvicorn main:app --reload --host 0.0.0.0 --port 8000
"""
from fastapi import FastAPI
from pydantic import BaseModel
from datetime import datetime
import sqlite3
import threading

DB = "rides.db"
_lock = threading.Lock()


def init_db():
    con = sqlite3.connect(DB)
    con.execute(
        """CREATE TABLE IF NOT EXISTS records(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts TEXT, device_id TEXT,
            ax REAL, ay REAL, az REAL,
            roll REAL, pitch REAL, light REAL,
            event TEXT)"""
    )
    con.commit()
    con.close()


init_db()
app = FastAPI(title="智能骑行系统 V1")


class SensorData(BaseModel):
    device_id: str = "helmet-01"
    ax: float
    ay: float
    az: float
    roll: float
    pitch: float
    light: float
    event: str = "normal"   # ← 由ESP32本地判断后上传，后端不再重复判断


latest = {"event": "normal", "ts": None, "data": None}


@app.post("/upload")
def upload(d: SensorData):
    ts = datetime.now().isoformat(timespec="seconds")
    with _lock:
        con = sqlite3.connect(DB)
        con.execute(
            "INSERT INTO records(ts,device_id,ax,ay,az,roll,pitch,light,event)"
            " VALUES(?,?,?,?,?,?,?,?,?)",
            (ts, d.device_id, d.ax, d.ay, d.az, d.roll, d.pitch, d.light, d.event),
        )
        con.commit()
        con.close()
    latest.update({"event": d.event, "ts": ts, "data": d.dict()})
    return {"status": "ok", "event": d.event}


@app.get("/state")
def get_state():
    return latest


@app.get("/history")
def history(limit: int = 100):
    con = sqlite3.connect(DB)
    rows = con.execute(
        "SELECT ts,ax,ay,az,roll,pitch,light,event FROM records"
        " ORDER BY id DESC LIMIT ?",
        (limit,),
    ).fetchall()
    con.close()
    cols = ["ts", "ax", "ay", "az", "roll", "pitch", "light", "event"]
    return [dict(zip(cols, r)) for r in rows][::-1]  # 反转成时间正序


@app.get("/stats")
def stats():
    con = sqlite3.connect(DB)
    rows = con.execute(
        "SELECT event, COUNT(*) FROM records GROUP BY event"
    ).fetchall()
    con.close()
    return {e: c for e, c in rows}
