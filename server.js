'use strict';
/**
 * Backend del calibrador DIN — Node.js >= 18, sin dependencias.
 *   npm start            (PORT=3000 por defecto)
 *   ADMIN_PIN=123456     PIN para editar la tabla (si no se define, se genera uno al arrancar)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { calculate, validateTable } = require('./lib/din');

const PORT = Number(process.env.PORT) || 3000;
const PUB = path.join(__dirname, 'public');
const DATA = path.join(__dirname, 'data');
const TABLE_FILE = path.join(DATA, 'din_table.json');
const REC_FILE = path.join(DATA, 'records.json');
const BIND_FILE = path.join(DATA, 'bindings.json');
const FB_FILE = path.join(DATA, 'feedback.json');

let ADMIN_PIN = process.env.ADMIN_PIN;
if (!ADMIN_PIN) {
  ADMIN_PIN = String(crypto.randomInt(100000, 999999));
  console.log(`PIN de administrador generado para esta sesión: ${ADMIN_PIN}  (definí ADMIN_PIN para fijarlo)`);
}

fs.mkdirSync(DATA, { recursive: true });
if (!fs.existsSync(REC_FILE)) fs.writeFileSync(REC_FILE, '[]');
if (!fs.existsSync(BIND_FILE)) fs.writeFileSync(BIND_FILE, '[]');
if (!fs.existsSync(FB_FILE)) fs.writeFileSync(FB_FILE, '[]');

const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
function writeJSON(f, obj) {
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, f); // escritura atómica
}

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const failed = new Map(); // ip -> {n, until}
const fbSent = new Map(); // ip -> [timestamps] (límite de sugerencias)
function checkPin(req) {
  const ip = req.socket.remoteAddress || '?';
  const f = failed.get(ip);
  if (f && f.n >= 5 && Date.now() < f.until) return { ok: false, status: 429, error: 'Demasiados intentos. Probá en 10 minutos.' };
  const ok = crypto.timingSafeEqual(sha(req.headers['x-admin-pin'] || ''), sha(ADMIN_PIN));
  if (ok) { failed.delete(ip); return { ok: true }; }
  failed.set(ip, { n: (f && Date.now() < f.until ? f.n : 0) + 1, until: Date.now() + 10 * 60 * 1000 });
  return { ok: false, status: 401, error: 'PIN incorrecto' };
}

function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(isObj ? JSON.stringify(body) : body);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('Cuerpo demasiado grande'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('JSON inválido'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

const clean = (v, max = 120) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const csvCell = (v) => {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // evita inyección de fórmulas en planillas
  return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

async function api(req, res, url) {
  const { pathname } = url;

  if (req.method === 'GET' && pathname === '/api/health') return send(res, 200, { ok: true });

  if (req.method === 'GET' && pathname === '/api/table') return send(res, 200, readJSON(TABLE_FILE));

  if (req.method === 'GET' && pathname === '/api/bindings') return send(res, 200, readJSON(BIND_FILE));

  if (req.method === 'PUT' && pathname === '/api/table') {
    const auth = checkPin(req);
    if (!auth.ok) return send(res, auth.status, { error: auth.error });
    const body = await readBody(req);
    try { validateTable(body); } catch (e) { return send(res, 400, { error: e.message }); }
    writeJSON(TABLE_FILE, body);
    return send(res, 200, { ok: true });
  }

  // Sugerencias: cualquiera puede enviar (con límite por IP); solo el administrador (PIN) puede leerlas
  if (req.method === 'POST' && pathname === '/api/feedback') {
    const ip = req.socket.remoteAddress || '?';
    const now = Date.now();
    const recent = (fbSent.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
    if (recent.length >= 5) return send(res, 429, { error: 'Enviaste varias sugerencias seguidas. Probá de nuevo en unos minutos.' });
    const b = await readBody(req, 20 * 1024);
    const message = String(b.message == null ? '' : b.message).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, 1000);
    if (message.length < 3) return send(res, 400, { error: 'Escribí tu sugerencia antes de enviar' });
    const kind = ['sugerencia', 'error', 'otro'].includes(b.kind) ? b.kind : 'otro';
    const all = readJSON(FB_FILE);
    all.push({ id: crypto.randomUUID(), ts: new Date().toISOString(), kind, name: clean(b.name, 60), message });
    writeJSON(FB_FILE, all);
    recent.push(now); fbSent.set(ip, recent);
    return send(res, 201, { ok: true });
  }

  if (req.method === 'GET' && pathname === '/api/feedback') {
    const auth = checkPin(req);
    if (!auth.ok) return send(res, auth.status, { error: auth.error });
    return send(res, 200, readJSON(FB_FILE).slice(-200).reverse());
  }

  if (req.method === 'POST' && pathname === '/api/calc') {
    const r = calculate(readJSON(TABLE_FILE), await readBody(req));
    return send(res, r.ok ? 200 : 400, r.ok ? r : { error: r.errors.join('. ') });
  }

  if (req.method === 'POST' && pathname === '/api/records') {
    const b = await readBody(req);
    const table = readJSON(TABLE_FILE);
    const r = calculate(table, b.input || {});
    if (!r.ok) return send(res, 400, { error: r.errors.join('. ') });
    const dinSet = Number(b.dinSet);
    if (!Number.isFinite(dinSet) || dinSet <= 0 || dinSet > 25) return send(res, 400, { error: 'El DIN configurado no es válido' });
    const rec = {
      id: crypto.randomUUID(),
      ts: new Date().toISOString(),
      technician: clean(b.technician, 60),
      customer: clean(b.customer, 80),
      binding: clean(b.binding, 80),
      foot: ['izquierdo', 'derecho'].includes(b.foot) ? b.foot : '',
      sole: ['alpina', 'gripwalk', 'touring', 'wtr'].includes(b.sole) ? b.sole : '',
      notes: clean(b.notes, 300),
      input: r.input,
      dinCalculated: r.value,
      code: r.code,
      dinSet,
      differsFromCalculated: dinSet !== r.value,
      torqueTestOk: b.torqueTestOk === true,
      tableVerified: table.verified,
    };
    const all = readJSON(REC_FILE);
    all.push(rec);
    writeJSON(REC_FILE, all);
    return send(res, 201, rec);
  }

  if (req.method === 'GET' && pathname === '/api/records') {
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 100, 1), 1000);
    return send(res, 200, readJSON(REC_FILE).slice(-limit).reverse());
  }

  if (req.method === 'GET' && pathname === '/api/records.csv') {
    const head = ['fecha', 'tecnico', 'cliente', 'fijacion', 'pie', 'suela', 'peso_kg', 'altura_cm', 'edad', 'tipo', 'bsl_mm', 'codigo', 'din_calculado', 'din_configurado', 'test_torque_ok', 'tabla_verificada', 'notas'];
    const lines = [head.join(';')].concat(readJSON(REC_FILE).map((r) => [
      r.ts, r.technician, r.customer, r.binding, r.foot || '', r.sole || '', r.input.kg, r.input.cm, r.input.age, r.input.type, r.input.bsl,
      r.code, r.dinCalculated, r.dinSet, r.torqueTestOk ? 'si' : 'no', r.tableVerified ? 'si' : 'no', r.notes,
    ].map(csvCell).join(';')));
    return send(res, 200, '﻿' + lines.join('\n'), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="registros-din.csv"' });
  }

  return send(res, 404, { error: 'No encontrado' });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Método no permitido');
  let p;
  try { p = decodeURIComponent(pathname); } catch { return send(res, 400, 'Solicitud inválida'); }
  if (p === '/') p = '/index.html';
  const file = path.join(PUB, path.normalize(p));
  if (!file.startsWith(PUB + path.sep)) return send(res, 403, 'Prohibido');
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'No encontrado');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:",
      'Referrer-Policy': 'no-referrer',
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else serveStatic(req, res, url.pathname);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) send(res, status, { error: status === 500 ? 'Error interno' : e.message });
  }
});

server.listen(PORT, () => console.log(`Calibrador DIN en http://localhost:${PORT}`));
