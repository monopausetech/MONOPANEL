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
  const agg = new Map();
  for (const line of text.slice(0, lastNl).split('\n')) {
    const sp = line.indexOf(' ');
    if (sp < 1) continue;
    const host = line.slice(0, sp).toLowerCase().replace(/:\d+$/, '');
    const bytes = parseInt(line.slice(sp + 1), 10) || 0;
    const a = agg.get(host) || { bytes: 0, hits: 0 };
    a.bytes += bytes; a.hits++;
    agg.set(host, a);
  }
  const up = db.prepare(`INSERT INTO bandwidth (domain, month, bytes, hits) VALUES (?,?,?,?) ON CONFLICT(domain, month) DO UPDATE SET bytes = bytes + excluded.bytes, hits = hits + excluded.hits`);
  db.transaction(() => { for (const [host, a] of agg) up.run(host, month, a.bytes, a.hits); })();
  settings.set('bw_offset', offset + Buffer.byteLength(text.slice(0, lastNl + 1)));
  settings.set('bw_inode', inode);
}

module.exports = { collect };
