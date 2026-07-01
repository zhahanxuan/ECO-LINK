const http = require("http");
const fs = require("fs");
const path = require("path");

const root = __dirname;
const dataDir = path.join(root, "data");
const dbPath = path.join(dataDir, "db.json");
const port = Number(process.env.PORT || 8080);
const host = process.env.HOST || "127.0.0.1";
const maxRecords = 5000;

const defaultRules = {
  speedLimit: 30,
  leanLimit: 42,
  vibrationLimit: 1.2,
  brakeLimit: 4.5,
};

const simulator = {
  timer: null,
  running: false,
  mode: "demo",
  intervalMs: 1000,
  speed: 18,
  battery: 96,
  tick: 0,
  startedAt: null,
  lastRecord: null,
};

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

ensureDatabase();

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || `${host}:${port}`}`);

    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
      return;
    }

    serveStatic(url.pathname, response);
  } catch (error) {
    sendJson(response, 500, { error: "SERVER_ERROR", message: error.message });
  }
});

server.listen(port, host, () => {
  console.log(`ECO-Link data site: http://localhost:${port}`);
  console.log(`API health check: http://localhost:${port}/api/health`);
});

async function handleApi(request, response, url) {
  const method = request.method.toUpperCase();

  if (method === "OPTIONS") {
    sendJson(response, 204, null);
    return;
  }

  if (method === "GET" && url.pathname === "/api/health") {
    const db = readDb();
    sendJson(response, 200, {
      ok: true,
      records: db.records.length,
      dataFile: dbPath,
      timestamp: new Date().toISOString(),
    });
    return;
  }

  if (method === "GET" && url.pathname === "/api/records") {
    const db = readDb();
    const filter = url.searchParams.get("filter") || "all";
    const limit = clamp(Number(url.searchParams.get("limit") || 500), 1, maxRecords);
    const records = db.records
      .filter((record) => filter === "all" || record.status === filter)
      .slice(0, limit);

    sendJson(response, 200, { records, total: db.records.length });
    return;
  }

  if (method === "POST" && url.pathname === "/api/records") {
    const payload = await readJsonBody(request);
    const record = normalizeRecord(payload);
    const db = readDb();
    db.records.unshift(record);
    db.records = db.records.slice(0, maxRecords);
    db.updatedAt = new Date().toISOString();
    writeDb(db);
    sendJson(response, 201, { record, total: db.records.length });
    return;
  }

  if (method === "DELETE" && url.pathname === "/api/records") {
    const db = readDb();
    db.records = [];
    db.updatedAt = new Date().toISOString();
    writeDb(db);
    sendJson(response, 200, { ok: true, total: 0 });
    return;
  }

  if (method === "GET" && url.pathname === "/api/rules") {
    const db = readDb();
    sendJson(response, 200, { rules: { ...defaultRules, ...db.rules } });
    return;
  }

  if (method === "PUT" && url.pathname === "/api/rules") {
    const payload = await readJsonBody(request);
    const db = readDb();
    db.rules = normalizeRules(payload);
    db.records = db.records.map((record, index, records) => evaluateRecord(record, records[index + 1], db.rules));
    db.updatedAt = new Date().toISOString();
    writeDb(db);
    sendJson(response, 200, { rules: db.rules, records: db.records.length });
    return;
  }

  if (method === "GET" && url.pathname === "/api/simulator") {
    sendJson(response, 200, { simulator: getSimulatorState() });
    return;
  }

  if (method === "POST" && url.pathname === "/api/simulator/start") {
    const payload = await readJsonBody(request);
    startSimulator(payload);
    sendJson(response, 200, { simulator: getSimulatorState() });
    return;
  }

  if (method === "POST" && url.pathname === "/api/simulator/stop") {
    stopSimulator();
    sendJson(response, 200, { simulator: getSimulatorState() });
    return;
  }

  if (method === "POST" && url.pathname === "/api/simulator/next") {
    const payload = await readJsonBody(request);
    if (payload.mode) simulator.mode = normalizeSimulatorMode(payload.mode);
    const record = appendSimulatedRecord();
    sendJson(response, 201, { record, simulator: getSimulatorState() });
    return;
  }

  if (method === "GET" && url.pathname === "/api/export.csv") {
    const db = readDb();
    const csv = recordsToCsv(db.records);
    response.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="eco-link-ride-records-${new Date().toISOString().slice(0, 10)}.csv"`,
    });
    response.end(`\ufeff${csv}`);
    return;
  }

  sendJson(response, 404, { error: "NOT_FOUND", message: "API route not found" });
}

function serveStatic(urlPath, response) {
  const routePath = urlPath === "/" ? "index.html" : decodeURIComponent(urlPath).replace(/^\/+/, "");
  const safePath = path.normalize(routePath).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(root, safePath);

  if (!filePath.startsWith(root)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      response.writeHead(404);
      response.end("Not found");
      return;
    }

    response.writeHead(200, { "Content-Type": mime[path.extname(filePath)] || "application/octet-stream" });
    response.end(content);
  });
}

function ensureDatabase() {
  fs.mkdirSync(dataDir, { recursive: true });

  if (!fs.existsSync(dbPath)) {
    writeDb({
      records: [],
      rules: defaultRules,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
}

function readDb() {
  ensureDatabase();

  try {
    const data = JSON.parse(fs.readFileSync(dbPath, "utf8"));
    return {
      records: Array.isArray(data.records) ? data.records : [],
      rules: { ...defaultRules, ...(data.rules || {}) },
      createdAt: data.createdAt || new Date().toISOString(),
      updatedAt: data.updatedAt || new Date().toISOString(),
    };
  } catch {
    return {
      records: [],
      rules: defaultRules,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }
}

function writeDb(db) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(dbPath, `${JSON.stringify(db, null, 2)}\n`, "utf8");
}

function normalizeRecord(payload) {
  if (!payload || typeof payload !== "object") {
    throw new Error("Record payload must be an object");
  }

  const db = readDb();
  const record = {
    id: payload.id || createId(),
    time: payload.time || new Date().toISOString(),
    speed: numberOrThrow(payload.speed, "speed"),
    lean: numberOrThrow(payload.lean, "lean"),
    vibration: numberOrThrow(payload.vibration, "vibration"),
    battery: nullableNumber(payload.battery),
    latitude: nullableNumber(payload.latitude),
    longitude: nullableNumber(payload.longitude),
  };

  return evaluateRecord(record, db.records[0], db.rules);
}

function appendSimulatedRecord() {
  const db = readDb();
  const record = evaluateRecord(createSimulatedReading(db.records[0]), db.records[0], db.rules);
  db.records.unshift(record);
  db.records = db.records.slice(0, maxRecords);
  db.updatedAt = new Date().toISOString();
  writeDb(db);
  simulator.lastRecord = record;
  return record;
}

function startSimulator(config = {}) {
  simulator.mode = normalizeSimulatorMode(config.mode || simulator.mode);
  simulator.intervalMs = clamp(Number(config.intervalMs || simulator.intervalMs), 250, 5000);

  if (!simulator.running) {
    simulator.startedAt = new Date().toISOString();
    simulator.running = true;
  }

  if (simulator.timer) clearInterval(simulator.timer);
  appendSimulatedRecord();
  simulator.timer = setInterval(appendSimulatedRecord, simulator.intervalMs);
}

function stopSimulator() {
  if (simulator.timer) clearInterval(simulator.timer);
  simulator.timer = null;
  simulator.running = false;
}

function getSimulatorState() {
  return {
    running: simulator.running,
    mode: simulator.mode,
    intervalMs: simulator.intervalMs,
    startedAt: simulator.startedAt,
    tick: simulator.tick,
    lastRecord: simulator.lastRecord,
  };
}

function createSimulatedReading(previous) {
  simulator.tick += 1;
  simulator.battery = clamp(simulator.battery - randomBetween(0.01, 0.08), 8, 100);

  const phase = simulator.mode === "demo" ? simulator.tick % 36 : 0;
  let speedShift = randomBetween(-2.2, 2.8);
  let lean = randomBetween(-16, 16);
  let vibration = randomBetween(0.08, 0.55);

  if (simulator.mode === "sport") {
    speedShift += randomBetween(1.0, 4.2);
    lean = randomBetween(-34, 34);
    vibration = randomBetween(0.18, 0.9);
  }

  if (simulator.mode === "rough") {
    speedShift += randomBetween(-3.5, 2);
    lean = randomBetween(-28, 28);
    vibration = randomBetween(0.85, 1.8);
  }

  if (simulator.mode === "risk" || (simulator.mode === "demo" && phase >= 24 && phase < 31)) {
    speedShift -= randomBetween(7, 14);
    lean = randomBetween(-58, 58);
    vibration = randomBetween(1.1, 2.4);
  } else if (simulator.mode === "demo" && phase >= 12 && phase < 18) {
    speedShift -= randomBetween(5, 11);
    vibration = randomBetween(0.25, 0.9);
  } else if (simulator.mode === "demo" && phase >= 18 && phase < 24) {
    lean = randomBetween(-50, 50);
    vibration = randomBetween(0.2, 0.75);
  }

  simulator.speed = clamp((previous?.speed ?? simulator.speed) + speedShift, 0, simulator.mode === "sport" ? 48 : 42);

  return {
    id: createId(),
    time: new Date().toISOString(),
    speed: simulator.speed,
    lean,
    vibration,
    battery: simulator.battery,
    latitude: 32.0603 + randomBetween(-0.006, 0.006),
    longitude: 118.7969 + randomBetween(-0.006, 0.006),
    source: "simulator",
  };
}

function normalizeSimulatorMode(mode) {
  return ["demo", "city", "sport", "rough", "risk"].includes(mode) ? mode : "demo";
}

function evaluateRecord(record, previous, rules = defaultRules) {
  const previousTime = previous ? new Date(previous.time).getTime() : new Date(record.time).getTime() - 1000;
  const deltaSeconds = Math.max((new Date(record.time).getTime() - previousTime) / 1000, 1);
  const speedDropMs = previous ? ((previous.speed - record.speed) * 1000) / 3600 / deltaSeconds : 0;
  const warnings = [];

  if (record.speed >= rules.speedLimit) warnings.push("速度偏高");
  if (Math.abs(record.lean) >= rules.leanLimit) warnings.push("姿态异常");
  if (record.vibration >= rules.vibrationLimit) warnings.push("碰撞风险");
  if (speedDropMs >= rules.brakeLimit) warnings.push("急减速");
  if (record.battery !== null && record.battery <= 15) warnings.push("低电量");

  return {
    ...record,
    deceleration: Math.max(0, speedDropMs),
    warnings,
    status: warnings.length ? "warning" : "normal",
  };
}

function normalizeRules(payload) {
  const source = payload?.rules || payload || {};

  return {
    speedLimit: clamp(Number(source.speedLimit ?? defaultRules.speedLimit), 5, 80),
    leanLimit: clamp(Number(source.leanLimit ?? defaultRules.leanLimit), 10, 90),
    vibrationLimit: clamp(Number(source.vibrationLimit ?? defaultRules.vibrationLimit), 0.2, 5),
    brakeLimit: clamp(Number(source.brakeLimit ?? defaultRules.brakeLimit), 1, 12),
  };
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        request.destroy();
        reject(new Error("Request body is too large"));
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    request.on("error", reject);
  });
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });

  response.end(payload === null ? "" : JSON.stringify(payload));
}

function recordsToCsv(records) {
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
  const rows = records.map((record) => [
    record.time,
    record.speed?.toFixed ? record.speed.toFixed(2) : record.speed,
    record.lean?.toFixed ? record.lean.toFixed(0) : record.lean,
    record.vibration?.toFixed ? record.vibration.toFixed(3) : record.vibration,
    record.battery == null ? "" : record.battery,
    record.deceleration?.toFixed ? record.deceleration.toFixed(2) : record.deceleration,
    record.latitude ?? "",
    record.longitude ?? "",
    record.status,
    Array.isArray(record.warnings) ? record.warnings.join("|") : "",
  ]);

  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function numberOrThrow(value, name) {
  const number = Number(value);

  if (Number.isNaN(number)) {
    throw new Error(`${name} must be a number`);
  }

  return number;
}

function nullableNumber(value) {
  const number = Number(value);
  return value === null || value === undefined || value === "" || Number.isNaN(number) ? null : number;
}

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function clamp(value, min, max) {
  const number = Number.isNaN(value) ? min : value;
  return Math.min(Math.max(number, min), max);
}

function createId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}
