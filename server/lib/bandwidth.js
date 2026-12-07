'use strict';
// Incremental reader for the shared nginx bandwidth log ("$host $bytes_sent" per request).
const fs = require('fs');
const db = require('../db');
const config = require('../config');
const settings = require('./settings');

const FILE = `${config.nginxLogDir}/bandwidth.log`;
const MAX_CHUNK = 64 * 1024 * 1024;

function collect() {
  let st;
  try { st = fs.statSync(FILE); } catch (_) { return; }
  let offset = parseInt(settings.get('bw_offset'), 10) || 0;
  const inode = String(st.ino);
  if (settings.get('bw_inode') !== inode || st.size < offset) offset = 0;
  if (st.size === offset) return;
  const len = Math.min(MAX_CHUNK, st.size - offset);
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(FILE, 'r');
  try { fs.readSync(fd, buf, 0, len, offset); } finally { fs.closeSync(fd); }
  const text = buf.toString('utf8');
  const lastNl = text.lastIndexOf('\n');
  if (lastNl < 0) return;
  const month = new Date().toISOString().slice(0, 7);
  const day = new Date().toISOString().slice(0, 10);
  const agg = new Map();
  for (const line of text.slice(0, lastNl).split('\n')) {
    // "$host $bytes_sent $remote_addr" (older lines have no address)
    const [rawHost, rawBytes, ip] = line.split(' ');
    if (!rawHost || rawBytes === undefined) continue;
    const host = rawHost.toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '');
    const a = agg.get(host) || { bytes: 0, hits: 0, ips: new Set() };
    a.bytes += parseInt(rawBytes, 10) || 0; a.hits++;
    if (ip && a.ips.size < 200000) a.ips.add(ip);
    agg.set(host, a);
  }
  const up = db.prepare(`INSERT INTO bandwidth (domain, month, bytes, hits) VALUES (?,?,?,?) ON CONFLICT(domain, month) DO UPDATE SET bytes = bytes + excluded.bytes, hits = hits + excluded.hits`);
  const vday = db.prepare(`INSERT INTO visitor_days (domain, day, hits) VALUES (?,?,?) ON CONFLICT(domain, day) DO UPDATE SET hits = hits + excluded.hits`);
  const vip = db.prepare('INSERT OR IGNORE INTO visitor_ips (domain, day, ip) VALUES (?,?,?)');
  db.transaction(() => {
    for (const [host, a] of agg) {
      up.run(host, month, a.bytes, a.hits);
      vday.run(host, day, a.hits);
      for (const ip of a.ips) vip.run(host, day, ip);
    }
  })();
  settings.set('bw_offset', offset + Buffer.byteLength(text.slice(0, lastNl + 1)));
  settings.set('bw_inode', inode);
}

// Keep ~5 weeks of per-day unique visitor data.
function prune() { db.prepare(`DELETE FROM visitor_ips WHERE day < date('now','-35 days')`).run(); db.prepare(`DELETE FROM visitor_days WHERE day < date('now','-400 days')`).run(); }

module.exports = { collect, prune };
