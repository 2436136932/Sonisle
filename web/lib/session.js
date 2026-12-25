'use strict';
/** Per-platform cookie sessions for QQ Music and Bilibili (NetEase keeps its own store). */

const fs = require('fs');
const path = require('path');

class SessionStore {
  constructor(file) {
    this.file = file;
    this.data = { qq: {}, bilibili: {} };
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') {
        this.data = Object.assign({ qq: {}, bilibili: {} }, raw);
      }
    } catch {
      /* first run */
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('[session] save failed:', e.message);
    }
  }

  get(platform) {
    return this.data[platform] || {};
  }

  put(platform, cookies) {
    this.data[platform] = Object.assign({}, cookies);
    this.save();
  }

  clear(platform) {
    this.data[platform] = {};
    this.save();
  }

  merge(platform, cookies) {
    const current = this.get(platform);
    let changed = false;
    for (const [k, v] of Object.entries(cookies || {})) {
      if (!v) continue;
      if (current[k] !== v) {
        current[k] = String(v);
        changed = true;
      }
    }
    if (changed) {
      this.data[platform] = current;
      this.save();
    }
    return changed;
  }

  mergeSetCookie(platform, setCookie) {
    if (!setCookie) return false;
    const list = Array.isArray(setCookie) ? setCookie : [setCookie];
    const jar = {};
    for (const line of list) {
      const pair = String(line).split(';')[0];
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const key = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!key || value === '') continue;
      jar[key] = value;
    }
    return this.merge(platform, jar);
  }

  header(platform) {
    return Object.entries(this.get(platform))
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  importRaw(platform, raw) {
    const parts = String(raw || '').split(/[;\n\r]+/);
    const jar = {};
    for (const part of parts) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const key = part.slice(0, eq).trim();
      const value = part.slice(eq + 1).trim();
      if (key && value) jar[key] = value;
    }
    const count = Object.keys(jar).length;
    if (count) this.merge(platform, jar);
    return count;
  }
}

module.exports = { SessionStore };
