'use strict';
// Background jobs: long-running work (SSL, deploys, backups, imports, VPS builds) runs here with a live log.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const config = require('../config');
const { now } = require('./util');

const MAX_CONCURRENT = 3;
const queue = [];
let running = 0;

// Only the panel process may do this: the CLI (MP_CLI=1) runs beside a live panel whose jobs are still running.
if (!process.env.MP_CLI) db.prepare(`UPDATE jobs SET status = 'failed', error = 'Interrupted by panel restart', finished_at = ? WHERE status IN ('queued','running')`).run(now());

const logFile = (id) => path.join(config.jobsDir, `${id}.log`);

function create({ userId = null, type, title }, fn) {
  const id = db.prepare('INSERT INTO jobs (user_id, type, title, status) VALUES (?,?,?,?)').run(userId, type, title, 'queued').lastInsertRowid;
  fs.writeFileSync(logFile(id), `[${now()}] Queued: ${title}\n`);
  queue.push({ id, fn });
  pump();
  return id;
}

function pump() {
  while (running < MAX_CONCURRENT && queue.length) {
    const { id, fn } = queue.shift();
    running++;
    execute(id, fn).finally(() => { running--; pump(); });
  }
}

async function execute(id, fn) {
  const fd = fs.openSync(logFile(id), 'a');
  const log = (text) => {
    const s = String(text);
    try { fs.writeSync(fd, s.endsWith('\n') ? s : s + '\n'); } catch (_) {}
  };
  db.prepare('UPDATE jobs SET status = ?, started_at = ? WHERE id = ?').run('running', now(), id);
  log(`[${now()}] Started`);
  try {
    const result = await fn({ id, log });
    log(`[${now()}] Finished successfully`);
    db.prepare('UPDATE jobs SET status = ?, finished_at = ? WHERE id = ?').run('success', now(), id);
    return result;
  } catch (e) {
    log(`[${now()}] ERROR: ${e.message}`);
    db.prepare('UPDATE jobs SET status = ?, error = ?, finished_at = ? WHERE id = ?').run('failed', String(e.message).slice(0, 2000), now(), id);
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
  }
}

function get(id) { return db.prepare('SELECT * FROM jobs WHERE id = ?').get(id); }
// Resolves once nothing is queued or running in this process (the CLI waits for this before exiting).
function idle() {
  return new Promise((resolve) => { const t = setInterval(() => { if (!running && !queue.length) { clearInterval(t); resolve(); } }, 250); });
}
function readLog(id, offset = 0) {
  try {
    const buf = fs.readFileSync(logFile(id));
    return { log: buf.subarray(offset).toString('utf8'), size: buf.length };
  } catch (_) { return { log: '', size: 0 }; }
}
function list(userId, limit = 100) {
  return userId
    ? db.prepare('SELECT * FROM jobs WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit)
    : db.prepare('SELECT j.*, u.username FROM jobs j LEFT JOIN users u ON u.id = j.user_id ORDER BY j.id DESC LIMIT ?').all(limit);
}
function prune(days = 30) {
  const old = db.prepare(`SELECT id FROM jobs WHERE created_at < datetime('now', ?)`).all(`-${days} days`);
  for (const { id } of old) { try { fs.unlinkSync(logFile(id)); } catch (_) {} }
  db.prepare(`DELETE FROM jobs WHERE created_at < datetime('now', ?)`).run(`-${days} days`);
}

module.exports = { create, get, readLog, list, prune, idle };
