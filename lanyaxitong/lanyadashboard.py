"""
智能骑行系统 V1 —— 可视化界面 (Streamlit)
职责：只做展示 —— 读后端数据，画状态/曲线/统计。不做任何判断。
运行：streamlit run dashboard.py
"""
import time
import requests
import pandas as pd
import streamlit as st

BACKEND = "http://localhost:8000"

st.set_page_config(page_title="智能骑行系统 V1", page_icon="🚴", layout="wide")
st.title("🚴 智能骑行安全监测系统 V1")

# 事件 -> (显示文字, 用哪个提示样式)
STYLE = {
    "normal": ("正常骑行", st.success),
    "brake":  ("⚠️ 急刹车", st.warning),
    "fall":   ("🆘 疑似摔倒", st.error),
    "night":  ("🌙 夜间骑行", st.info),
}


def fetch(path):
    return requests.get(f"{BACKEND}{path}", timeout=1).json()


try:
    state = fetch("/state")
    hist = fetch("/history?limit=100")
    stat = fetch("/stats")
except Exception:
    st.error("无法连接后端。请先启动：uvicorn main:app --port 8000")
    st.stop()

col1, col2 = st.columns([1, 2])

with col1:
    st.subheader("当前状态")
    event = state.get("event", "normal")
    label, fn = STYLE.get(event, (event, st.write))
    fn(label)
    st.caption(f"更新时间：{state.get('ts', '-')}")

    st.subheader("事件统计（帧数）")
    st.metric("急刹", stat.get("brake", 0))
    st.metric("摔倒", stat.get("fall", 0))
    st.metric("夜间", stat.get("night", 0))

with col2:
    if hist:
        df = pd.DataFrame(hist)
        st.subheader("加速度曲线")
        st.line_chart(df.set_index("ts")[["ax", "ay", "az"]])
        st.subheader("最近记录")
        st.dataframe(
            df[["ts", "ax", "roll", "light", "event"]].tail(12),
            use_container_width=True,
        )
    else:
        st.info("暂无数据，请启动 simulator.py 或连接设备。")

# 每秒自动刷新
time.sleep(1)
st.rerun()
