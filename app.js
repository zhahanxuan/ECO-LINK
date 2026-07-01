const STORAGE_KEY = "eco-link-ride-records";
const SETTINGS_KEY = "eco-link-rule-settings";
const API_BASE = window.location.protocol.startsWith("http") ? "" : "http://localhost:8080";
let simulatorPollTimer = null;

const state = {
  device: null,
  server: null,
  characteristic: null,
  records: loadRecords(),
  filter: "all",
  lastReading: null,
  rules: loadRules(),
  simulator: {
    running: false,
    mode: "demo",
    intervalMs: 1000,
    tick: 0,
  },
};

const elements = {
  connectButton: document.querySelector("#connectButton"),
  disconnectButton: document.querySelector("#disconnectButton"),
  simulateButton: document.querySelector("#simulateButton"),
  exportButton: document.querySelector("#exportButton"),
  clearButton: document.querySelector("#clearButton"),
  simulatorStartButton: document.querySelector("#simulatorStartButton"),
  simulatorStopButton: document.querySelector("#simulatorStopButton"),
  simulatorMode: document.querySelector("#simulatorMode"),
  simulatorRate: document.querySelector("#simulatorRate"),
  simulatorRateValue: document.querySelector("#simulatorRateValue"),
  simulatorStatus: document.querySelector("#simulatorStatus"),
  connectionText: document.querySelector("#connectionText"),
  statusDot: document.querySelector("#statusDot"),
  speedValue: document.querySelector("#speedValue"),
  speedNote: document.querySelector("#speedNote"),
  leanValue: document.querySelector("#leanValue"),
  vibrationValue: document.querySelector("#vibrationValue"),
  batteryValue: document.querySelector("#batteryValue"),
  recordCount: document.querySelector("#recordCount"),
  alertList: document.querySelector("#alertList"),
  recordsBody: document.querySelector("#recordsBody"),
  chart: document.querySelector("#rideChart"),
  serviceUuid: document.querySelector("#serviceUuid"),
  characteristicUuid: document.querySelector("#characteristicUuid"),
  parserMode: document.querySelector("#parserMode"),
  speedLimit: document.querySelector("#speedLimit"),
  leanLimit: document.querySelector("#leanLimit"),
  vibrationLimit: document.querySelector("#vibrationLimit"),
  brakeLimit: document.querySelector("#brakeLimit"),
  filterButtons: [...document.querySelectorAll("[data-filter]")],
};

elements.connectButton.addEventListener("click", connectBluetooth);
elements.disconnectButton.addEventListener("click", disconnectBluetooth);
elements.simulateButton.addEventListener("click", addSimulatedReading);
elements.exportButton.addEventListener("click", exportCsv);
elements.clearButton.addEventListener("click", clearRecords);
elements.simulatorStartButton.addEventListener("click", startBackendSimulator);
elements.simulatorStopButton.addEventListener("click", stopBackendSimulator);
elements.simulatorMode.addEventListener("change", handleSimulatorConfigChange);
elements.simulatorRate.addEventListener("input", updateSimulatorRateLabel);
elements.simulatorRate.addEventListener("change", handleSimulatorConfigChange);
elements.filterButtons.forEach((button) => {
  button.addEventListener("click", () => {
    state.filter = button.dataset.filter;
    elements.filterButtons.forEach((item) => item.classList.toggle("is-selected", item === button));
    render();
  });
});

[elements.speedLimit, elements.leanLimit, elements.vibrationLimit, elements.brakeLimit].forEach((input) => {
  input.addEventListener("change", () => {
    state.rules = readRulesFromForm();
    state.records = state.records.map((record, index, records) => evaluateReading(record, records[index + 1]));
    saveRules();
    saveRecords();
    render();
    saveRulesToBackend();
  });
});

window.addEventListener("resize", drawChart);
initApp();

async function initApp() {
  applyRulesToForm();
  render();
  await loadBackendState();
}

async function connectBluetooth() {
  if (!navigator.bluetooth) {
    showTransientAlert("当前浏览器不支持 Web Bluetooth。请使用 Chrome 或 Edge 打开 localhost 地址。", "danger");
    return;
  }

  const serviceUuid = elements.serviceUuid.value.trim();
  const characteristicUuid = elements.characteristicUuid.value.trim();

  try {
    setConnecting(true);
    state.device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [serviceUuid],
    });
    state.device.addEventListener("gattserverdisconnected", handleDisconnect);

    state.server = await state.device.gatt.connect();
    const service = await state.server.getPrimaryService(serviceUuid);
    state.characteristic = await service.getCharacteristic(characteristicUuid);
    await state.characteristic.startNotifications();
    state.characteristic.addEventListener("characteristicvaluechanged", handleBluetoothValue);

    updateConnection(true, state.device.name || "ECO-Link 模块");
  } catch (error) {
    showTransientAlert(`连接失败：${error.message}`, "danger");
    updateConnection(false);
  } finally {
    setConnecting(false);
  }
}

function disconnectBluetooth() {
  if (state.characteristic) {
    state.characteristic.removeEventListener("characteristicvaluechanged", handleBluetoothValue);
  }

  if (state.device?.gatt?.connected) {
    state.device.gatt.disconnect();
  }

  handleDisconnect();
}

function handleDisconnect() {
  state.server = null;
  state.characteristic = null;
  updateConnection(false);
}

function handleBluetoothValue(event) {
  const value = event.target.value;
  const text = new TextDecoder("utf-8").decode(value).trim();
  const parsed = parseReading(text);

  if (!parsed) {
    showTransientAlert(`收到无法解析的数据：${text}`, "danger");
    return;
  }

  addReading(parsed);
}

function parseReading(text) {
  try {
    if (elements.parserMode.value === "json") {
      return normalizeReading(JSON.parse(text));
    }

    const [speed, lean, vibration, battery, latitude, longitude] = text.split(",").map(Number);
    return normalizeReading({ speed, lean, vibration, battery, latitude, longitude });
  } catch {
    return null;
  }
}

function normalizeReading(data) {
  const reading = {
    time: new Date().toISOString(),
    speed: Number(data.speed),
    lean: Number(data.lean),
    vibration: Number(data.vibration),
    battery: Number(data.battery),
    latitude: nullableNumber(data.latitude),
    longitude: nullableNumber(data.longitude),
  };

  if ([reading.speed, reading.lean, reading.vibration].some((value) => Number.isNaN(value))) {
    return null;
  }

  reading.battery = Number.isNaN(reading.battery) ? null : reading.battery;
  return evaluateReading(reading, state.records[0]);
}

function evaluateReading(reading, previous) {
  const deltaSeconds = previous ? Math.max((new Date(reading.time) - new Date(previous.time)) / 1000, 1) : 1;
  const speedDropMs = previous ? ((previous.speed - reading.speed) * 1000) / 3600 / deltaSeconds : 0;
  const warnings = [];

  if (reading.speed >= state.rules.speedLimit) warnings.push("速度偏高");
  if (Math.abs(reading.lean) >= state.rules.leanLimit) warnings.push("姿态异常");
  if (reading.vibration >= state.rules.vibrationLimit) warnings.push("碰撞风险");
  if (speedDropMs >= state.rules.brakeLimit) warnings.push("急减速");
  if (reading.battery !== null && reading.battery <= 15) warnings.push("低电量");

  return {
    ...reading,
    deceleration: Math.max(0, speedDropMs),
    warnings,
    status: warnings.length ? "warning" : "normal",
  };
}

async function addReading(reading) {
  state.records.unshift(reading);
  state.records = state.records.slice(0, 500);
  state.lastReading = reading;
  saveRecords();
  render();

  try {
    const saved = await apiRequest("/api/records", {
      method: "POST",
      body: JSON.stringify(reading),
    });
    state.records[0] = saved.record;
    state.lastReading = saved.record;
    saveRecords();
    render();
  } catch (error) {
    console.warn("Backend record sync failed:", error);
  }
}

function addSimulatedReading() {
  if (window.location.protocol.startsWith("http")) {
    addBackendSimulatedReading();
    return;
  }

  const previousSpeed = state.records[0]?.speed ?? 18;
  const suddenBrake = Math.random() > 0.78;
  const nextSpeed = suddenBrake ? previousSpeed - randomBetween(8, 16) : previousSpeed + randomBetween(-4, 5);
  const reading = normalizeReading({
    speed: clamp(nextSpeed, 0, 42),
    lean: randomBetween(-48, 48),
    vibration: Math.max(0.02, randomBetween(0.02, 1.65)),
    battery: clamp((state.records[0]?.battery ?? 96) - randomBetween(0, 0.35), 8, 100),
    latitude: 32.0603 + randomBetween(-0.005, 0.005),
    longitude: 118.7969 + randomBetween(-0.005, 0.005),
  });

  addReading(reading);
}

async function addBackendSimulatedReading() {
  try {
    const response = await apiRequest("/api/simulator/next", {
      method: "POST",
      body: JSON.stringify({ mode: elements.simulatorMode.value }),
    });
    state.records.unshift(response.record);
    state.records = state.records.slice(0, 500);
    state.lastReading = response.record;
    state.simulator = response.simulator;
    saveRecords();
    render();
    renderSimulator();
  } catch (error) {
    console.warn("Backend simulator failed:", error);
    showTransientAlert("后端模拟器不可用，已改用本地临时数据。", "danger");
    const previousSpeed = state.records[0]?.speed ?? 18;
    const reading = normalizeReading({
      speed: clamp(previousSpeed + randomBetween(-4, 5), 0, 42),
      lean: randomBetween(-48, 48),
      vibration: Math.max(0.02, randomBetween(0.02, 1.65)),
      battery: clamp((state.records[0]?.battery ?? 96) - randomBetween(0, 0.35), 8, 100),
      latitude: 32.0603 + randomBetween(-0.005, 0.005),
      longitude: 118.7969 + randomBetween(-0.005, 0.005),
    });
    addReading(reading);
  }
}

async function startBackendSimulator() {
  try {
    const response = await apiRequest("/api/simulator/start", {
      method: "POST",
      body: JSON.stringify({
        mode: elements.simulatorMode.value,
        intervalMs: Number(elements.simulatorRate.value),
      }),
    });
    state.simulator = response.simulator;
    renderSimulator();
    startSimulatorPolling();
    await loadBackendRecords();
  } catch (error) {
    console.warn("Backend simulator start failed:", error);
    showTransientAlert("启动模拟器失败，请确认 Node 服务正在运行。", "danger");
  }
}

async function stopBackendSimulator() {
  try {
    const response = await apiRequest("/api/simulator/stop", { method: "POST" });
    state.simulator = response.simulator;
    renderSimulator();
    stopSimulatorPolling();
  } catch (error) {
    console.warn("Backend simulator stop failed:", error);
  }
}

async function handleSimulatorConfigChange() {
  updateSimulatorRateLabel();
  if (!state.simulator.running) return;
  await startBackendSimulator();
}

function updateSimulatorRateLabel() {
  elements.simulatorRateValue.textContent = `${(Number(elements.simulatorRate.value) / 1000).toFixed(2)} 秒/条`;
}

function renderSimulator() {
  elements.simulatorMode.value = state.simulator.mode || "demo";
  elements.simulatorRate.value = state.simulator.intervalMs || 1000;
  updateSimulatorRateLabel();

  elements.simulatorStartButton.disabled = state.simulator.running;
  elements.simulatorStopButton.disabled = !state.simulator.running;
  elements.simulatorStatus.textContent = state.simulator.running
    ? `运行中，已生成 ${state.simulator.tick || 0} 条`
    : "已停止";
}

function startSimulatorPolling() {
  stopSimulatorPolling();
  simulatorPollTimer = window.setInterval(refreshSimulatorRecords, 1000);
}

function stopSimulatorPolling() {
  if (simulatorPollTimer) {
    window.clearInterval(simulatorPollTimer);
    simulatorPollTimer = null;
  }
}

async function refreshSimulatorRecords() {
  try {
    await Promise.all([loadBackendRecords(), loadBackendSimulator()]);
  } catch (error) {
    console.warn("Simulator polling failed:", error);
  }
}

function render() {
  const latest = state.records[0];

  elements.speedValue.textContent = latest ? latest.speed.toFixed(1) : "0.0";
  elements.leanValue.textContent = latest ? latest.lean.toFixed(0) : "0";
  elements.vibrationValue.textContent = latest ? latest.vibration.toFixed(2) : "0.00";
  elements.batteryValue.textContent = latest?.battery == null ? "--" : latest.battery.toFixed(0);
  elements.speedNote.textContent = latest
    ? `最近更新 ${new Date(latest.time).toLocaleTimeString("zh-CN", { hour12: false })}`
    : "等待模块上报";
  elements.recordCount.textContent = `${state.records.length} 条记录`;

  renderAlerts();
  renderTable();
  drawChart();
}

function renderAlerts() {
  const warnings = state.records.filter((record) => record.status === "warning").slice(0, 5);

  if (!warnings.length) {
    elements.alertList.innerHTML = '<div class="empty-state">暂无异常记录，骑行状态稳定。</div>';
    return;
  }

  elements.alertList.innerHTML = warnings
    .map((record) => {
      return `
        <div class="alert-item ${record.warnings.includes("碰撞风险") ? "danger" : ""}">
          <strong>${record.warnings.join("、")}</strong><br />
          ${formatTime(record.time)}，速度 ${record.speed.toFixed(1)} km/h，倾角 ${record.lean.toFixed(0)}°，振动 ${record.vibration.toFixed(2)}g
        </div>
      `;
    })
    .join("");
}

function renderTable() {
  const records = state.records.filter((record) => state.filter === "all" || record.status === state.filter);

  if (!records.length) {
    elements.recordsBody.innerHTML = '<tr><td colspan="7" class="empty-cell">暂无匹配记录</td></tr>';
    return;
  }

  elements.recordsBody.innerHTML = records
    .slice(0, 160)
    .map(
      (record) => `
        <tr>
          <td>${formatTime(record.time)}</td>
          <td>${record.speed.toFixed(1)} km/h</td>
          <td>${record.lean.toFixed(0)}°</td>
          <td>${record.vibration.toFixed(2)} g</td>
          <td>${record.battery == null ? "--" : `${record.battery.toFixed(0)}%`}</td>
          <td>${record.deceleration.toFixed(1)}</td>
          <td><span class="status-pill ${record.status}">${record.status === "warning" ? "异常" : "正常"}</span></td>
        </tr>
      `,
    )
    .join("");
}

function drawChart() {
  const canvas = elements.chart;
  const context = canvas.getContext("2d");
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;

  canvas.width = width * ratio;
  canvas.height = height * ratio;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);

  const padding = { top: 28, right: 26, bottom: 34, left: 42 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const records = state.records.slice(0, 40).reverse();

  drawGrid(context, padding, chartWidth, chartHeight);

  if (records.length < 2) {
    context.fillStyle = "#60707d";
    context.font = "14px Microsoft YaHei, Arial";
    context.fillText("连接蓝牙或点击模拟数据后显示趋势", padding.left, height / 2);
    return;
  }

  drawLine(context, records, "speed", "#1f8a5f", 45, padding, chartWidth, chartHeight);
  drawLine(context, records, "lean", "#167d8f", 55, padding, chartWidth, chartHeight, true);
  drawLine(context, records, "vibration", "#f2a900", 2, padding, chartWidth, chartHeight);

  context.fillStyle = "#1f8a5f";
  context.font = "12px Microsoft YaHei, Arial";
  context.fillText("速度", padding.left, 18);
  context.fillStyle = "#167d8f";
  context.fillText("倾角", padding.left + 42, 18);
  context.fillStyle = "#a16207";
  context.fillText("振动", padding.left + 84, 18);
}

function drawGrid(context, padding, chartWidth, chartHeight) {
  context.strokeStyle = "#dde5e8";
  context.lineWidth = 1;

  for (let index = 0; index <= 4; index += 1) {
    const y = padding.top + (chartHeight / 4) * index;
    context.beginPath();
    context.moveTo(padding.left, y);
    context.lineTo(padding.left + chartWidth, y);
    context.stroke();
  }
}

function drawLine(context, records, key, color, maxValue, padding, chartWidth, chartHeight, absolute = false) {
  context.strokeStyle = color;
  context.lineWidth = 3;
  context.beginPath();

  records.forEach((record, index) => {
    const rawValue = absolute ? Math.abs(record[key]) : record[key];
    const value = clamp(rawValue, 0, maxValue);
    const x = padding.left + (chartWidth / (records.length - 1)) * index;
    const y = padding.top + chartHeight - (value / maxValue) * chartHeight;

    if (index === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  });

  context.stroke();
}

function exportCsv() {
  if (!state.records.length) {
    showTransientAlert("暂无可导出的记录。", "danger");
    return;
  }

  if (window.location.protocol.startsWith("http")) {
    window.location.href = "/api/export.csv";
    return;
  }

  const header = [
    "time",
    "speed_kmh",
    "lean_degree",
    "vibration_g",
    "battery_percent",
    "deceleration_ms2",
    "latitude",
    "longitude",
    "status",
    "warnings",
  ];
  const rows = state.records.map((record) => [
    record.time,
    record.speed.toFixed(2),
    record.lean.toFixed(0),
    record.vibration.toFixed(3),
    record.battery == null ? "" : record.battery.toFixed(0),
    record.deceleration.toFixed(2),
    record.latitude ?? "",
    record.longitude ?? "",
    record.status,
    record.warnings.join("|"),
  ]);
  const csv = [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
  const blob = new Blob([`\ufeff${csv}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `eco-link-ride-records-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

async function clearRecords() {
  state.records = [];
  state.lastReading = null;
  saveRecords();
  render();

  try {
    await apiRequest("/api/records", { method: "DELETE" });
  } catch (error) {
    console.warn("Backend clear failed:", error);
  }
}

function updateConnection(connected, name = "") {
  elements.statusDot.classList.toggle("is-connected", connected);
  elements.connectionText.textContent = connected ? `已连接：${name}` : "未连接";
  elements.connectButton.disabled = connected;
  elements.disconnectButton.disabled = !connected;
}

function setConnecting(connecting) {
  elements.connectButton.disabled = connecting;
  elements.connectButton.innerHTML = connecting ? "连接中..." : '<span aria-hidden="true">⌁</span> 连接蓝牙';
}

function showTransientAlert(message, type = "warning") {
  const item = document.createElement("div");
  item.className = `alert-item ${type === "danger" ? "danger" : ""}`;
  item.textContent = message;
  elements.alertList.prepend(item);
  window.setTimeout(() => item.remove(), 5000);
}

function saveRecords() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.records));
}

function loadRecords() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];
  } catch {
    return [];
  }
}

function readRulesFromForm() {
  return {
    speedLimit: Number(elements.speedLimit.value),
    leanLimit: Number(elements.leanLimit.value),
    vibrationLimit: Number(elements.vibrationLimit.value),
    brakeLimit: Number(elements.brakeLimit.value),
  };
}

function applyRulesToForm() {
  elements.speedLimit.value = state.rules.speedLimit;
  elements.leanLimit.value = state.rules.leanLimit;
  elements.vibrationLimit.value = state.rules.vibrationLimit;
  elements.brakeLimit.value = state.rules.brakeLimit;
}

function saveRules() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.rules));
}

async function saveRulesToBackend() {
  try {
    const response = await apiRequest("/api/rules", {
      method: "PUT",
      body: JSON.stringify({ rules: state.rules }),
    });
    state.rules = response.rules;
    saveRules();
    await loadBackendRecords();
  } catch (error) {
    console.warn("Backend rules sync failed:", error);
  }
}

function loadRules() {
  const defaults = {
    speedLimit: 30,
    leanLimit: 42,
    vibrationLimit: 1.2,
    brakeLimit: 4.5,
  };

  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY)) };
  } catch {
    return defaults;
  }
}

function formatTime(value) {
  return new Date(value).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function nullableNumber(value) {
  const number = Number(value);
  return Number.isNaN(number) ? null : number;
}

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

async function loadBackendState() {
  try {
    const [rulesResponse, recordsResponse, simulatorResponse] = await Promise.all([
      apiRequest("/api/rules"),
      apiRequest("/api/records?limit=500"),
      apiRequest("/api/simulator"),
    ]);

    state.rules = rulesResponse.rules;
    state.records = recordsResponse.records;
    state.simulator = simulatorResponse.simulator;
    state.lastReading = state.records[0] || null;
    saveRules();
    saveRecords();
    applyRulesToForm();
    render();
    renderSimulator();
    if (state.simulator.running) startSimulatorPolling();
  } catch (error) {
    console.warn("Backend state load failed:", error);
  }
}

async function loadBackendRecords() {
  const response = await apiRequest("/api/records?limit=500");
  state.records = response.records;
  state.lastReading = state.records[0] || null;
  saveRecords();
  render();
}

async function loadBackendSimulator() {
  const response = await apiRequest("/api/simulator");
  state.simulator = response.simulator;
  renderSimulator();
}

async function apiRequest(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });

  if (!response.ok) {
    throw new Error(`API ${response.status}`);
  }

  if (response.status === 204) {
    return null;
  }

  return response.json();
}
