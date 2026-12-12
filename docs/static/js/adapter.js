/* Dual Data & Auth Adapter (Flask Server + Static GitHub Pages + Google Apps Script Sync) */
(function (global) {
  'use strict';

  const SESSION_KEY = 'exium_mups_session_v1';
  const CFG_OVERRIDE_KEY = 'exium_mups_cfg_override_v1';
  const CLOUD_URL_KEY = 'exium_mups_cloud_url_v1';

  // Pure JS SHA-256 fallback (for non-HTTPS LAN testing where crypto.subtle may be unavailable)
  function sha256Fallback(ascii) {
    function rightRotate(value, amount) { return (value >>> amount) | (value << (32 - amount)); }
    const maxWord = Math.pow(2, 32);
    let result = '';
    const words = [];
    const asciiBitLength = ascii.length * 8;
    const hash = [];
    const k = [];
    let primeCounter = 0;
    const isComposite = {};
    for (let candidate = 2; primeCounter < 64; candidate++) {
      if (!isComposite[candidate]) {
        for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
        hash[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
        k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
      }
    }
    ascii += '\x80';
    while ((ascii.length % 64) - 56) ascii += '\x00';
    for (let i = 0; i < ascii.length; i++) {
      const j = ascii.charCodeAt(i);
      words[i >> 2] |= j << (((3 - i) % 4) * 8);
    }
    words[words.length] = (asciiBitLength / maxWord) | 0;
    words[words.length] = asciiBitLength;
    for (let j = 0; j < words.length;) {
      const w = words.slice(j, (j += 16));
      const oldHash = hash.slice(0);
      for (let i = 0; i < 64; i++) {
        const w15 = w[i - 15], w2 = w[i - 2];
        const a = hash[0], e = hash[4];
        const temp1 = hash[7] + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) + ((e & hash[5]) ^ (~e & hash[6])) + k[i] +
          (w[i] = i < 16 ? w[i] : (w[i - 16] + (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) + w[i - 7] + (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) | 0);
        const temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
        hash[7] = hash[6]; hash[6] = hash[5]; hash[5] = hash[4];
        hash[4] = (hash[3] + temp1) | 0;
        hash[3] = hash[2]; hash[2] = hash[1]; hash[1] = hash[0];
        hash[0] = (temp1 + temp2) | 0;
      }
      for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
    }
    for (let i = 0; i < 8; i++) {
      for (let j = 3; j + 1; j--) {
        const b = (hash[i] >> (j * 8)) & 255;
        result += (b < 16 ? '0' : '') + b.toString(16);
      }
    }
    return result;
  }

  async function sha256Hex(str) {
    if (global.crypto && global.crypto.subtle) {
      const buf = new TextEncoder().encode(str);
      const dig = await global.crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(dig)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    const utf8 = unescape(encodeURIComponent(str));
    return sha256Fallback(utf8);
  }

  function computeWorkingCalendarJS(year, month, postedDay, excludedSet) {
    const daysInMonth = new Date(year, month, 0).getDate();
    const weekNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const allDays = [];
    const workingDays = [];
    let elapsed = 0;
    let remaining = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(year, month - 1, d);
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const isFriday = dt.getDay() === 5;
      const isHoliday = excludedSet.has(iso);
      const isWorking = !isFriday && !isHoliday;
      allDays.push({
        day: d,
        date: iso,
        weekday: weekNames[dt.getDay()],
        is_friday: isFriday,
        is_holiday: isHoliday,
        is_working: isWorking
      });
      if (isWorking) {
        workingDays.push(iso);
        if (d <= postedDay) elapsed++;
        else remaining++;
      }
    }
    return {
      year, month,
      ym: `${year}-${String(month).padStart(2, '0')}`,
      total_working_days: workingDays.length,
      elapsed_working_days: elapsed,
      remaining_working_days: remaining,
      working_days: workingDays,
      all_days: allDays
    };
  }

  function evalCriteria(rec, rules, terrMeta) {
    const criteria = (rules && rules.criteria) || [];
    if (!criteria.length) return { met: false, hits: 0, total: 0 };
    const tm = terrMeta || {};
    const map = {
      p_ach_pct: rec.p_ach != null ? rec.p_ach : (rec.ach || 0),
      ach_pct: rec.ach || 0,
      sales: rec.s || 0,
      emp_share_pct: rec.emp_pct || 0,
      emp_sales: rec.es || 0,
      growth_val: rec.gr_val || 0,
      growth_pct: rec.gr_pct || 0,
      days_cleared: rec.clr_days || 0,
      streak: rec.streak || 0,
      best_streak: rec.best_streak || 0,
      calls_total: rec.ct || 0,
      calls_exium: rec.ce || 0,
      calls_p1: rec.cp1 || 0,
      calls_uniq: rec.cu || 0,
      cov_pct: rec.cov_pct || 0,
      doc_total: tm.doc_total || 0,
      doc_exium: tm.doc_exium || 0
    };
    let hits = 0;
    for (const c of criteria) {
      const val = Number(map[c.metric] || 0);
      const tgt = Number(c.target || 0);
      const op = c.op || '>=';
      const ok = op === '>=' ? val >= tgt : op === '>' ? val > tgt : op === '<=' ? val <= tgt : val === tgt;
      if (ok) hits++;
    }
    const mode = (rules && rules.match_mode) || 'ALL';
    return { met: mode === 'ALL' ? hits === criteria.length : hits > 0, hits, total: criteria.length };
  }

  function reapplyConfigLocal(hierarchy, bundle, config) {
    const excluded = new Set(config.excluded_holidays || []);
    const budgets2027 = config.budgets_2027 || {};
    const months = bundle.months || {};
    const latestPosted = (bundle.meta && bundle.meta.latest_posted_date) || '';

    for (const ym of Object.keys(months)) {
      const [yr, mo] = ym.split('-').map(Number);
      const mobj = months[ym];
      const lastDayNum = latestPosted.startsWith(ym + '-') ? Number(latestPosted.split('-')[2]) : 0;
      const newCal = computeWorkingCalendarJS(yr, mo, lastDayNum, excluded);
      mobj.calendar = newCal;
      const totW = Math.max(newCal.total_working_days, 1);
      const remW = newCal.remaining_working_days;
      const ov = budgets2027[ym] || {};

      for (const sap of Object.keys(mobj.territories || {})) {
        const rec = mobj.territories[sap];
        if (ov[sap] !== undefined) rec.b = Number(ov[sap]);
        const fb = rec.b || 0;
        const s = rec.s || 0;
        if (excluded.size > 0 || !rec.pb || ov[sap] !== undefined) {
          rec.pb = fb > 0 ? Math.round((fb * newCal.elapsed_working_days / totW) * 100) / 100 : 0;
        }
        const pb = rec.pb || 0;
        rec.ach = fb > 0 ? Math.round((s / fb) * 1000) / 10 : 0;
        rec.p_ach = pb > 0 ? Math.round((s / pb) * 1000) / 10 : rec.ach;
        rec.gap = Math.max(0, Math.round((fb - s) * 100) / 100);
        rec.base_day = fb > 0 ? Math.round((fb / totW) * 100) / 100 : 0;
        const rawNext = remW > 0 ? (rec.gap / remW) : rec.gap;
        rec.next_day = fb > 0 ? Math.round(Math.max(rec.base_day, rawNext) * 100) / 100 : 0;

        let clr = 0, streak = 0, best = 0, cum = 0, wPassed = 0;
        const daily = rec.daily || [];
        newCal.all_days.forEach((dm, idx) => {
          const dv = Number(daily[idx] || 0);
          if (dm.date <= latestPosted && dm.is_working && lastDayNum > 0) {
            const remAtDay = Math.max(totW - wPassed, 1);
            const rawReq = fb > 0 ? (fb - cum) / remAtDay : 0;
            const req = fb > 0 ? Math.max(rec.base_day, rawReq) : 0;
            if (fb > 0 && dv >= req * 0.999) {
              clr++; streak++; if (streak > best) best = streak;
            } else {
              streak = 0;
            }
            wPassed++;
          }
          cum += dv;
        });
        rec.clr_days = clr;
        rec.streak = streak;
        rec.best_streak = best;
      }
    }

    for (const ym of Object.keys(budgets2027)) {
      const bmap = budgets2027[ym];
      if (!bmap || !Object.keys(bmap).length || months[ym]) continue;
      const [yr, mo] = ym.split('-').map(Number);
      const cal = computeWorkingCalendarJS(yr, mo, 0, excluded);
      const totW = Math.max(cal.total_working_days, 1);
      const terrs = {};
      for (const t of hierarchy.territories || []) {
        const fb = Number(bmap[t.sap_code] || 0);
        terrs[t.sap_code] = {
          b: Math.round(fb * 100) / 100, pb: 0, s: 0, pm: 0, es: 0, xs: 0,
          ach: 0, p_ach: 0, gap: Math.round(fb * 100) / 100,
          base_day: Math.round((fb / totW) * 100) / 100,
          next_day: Math.round((fb / totW) * 100) / 100,
          emp_pct: 0, gr_val: 0, gr_pct: 0, clr_days: 0, streak: 0, best_streak: 0,
          ct: 0, ce: 0, cp1: 0, cu: 0, cov_pct: 0,
          skus: [0, 0, 0, 0, 0], sku_buds: [0, 0, 0, 0, 0],
          daily: new Array(cal.all_days.length).fill(0),
          daily_calls: new Array(cal.all_days.length).fill(0)
        };
      }
      months[ym] = { calendar: cal, territories: terrs };
    }
  }

  function buildLeaderboard(bundle, config, hierarchy) {
    const out = {};
    const rulesMap = config.award_rules || {};
    const hMap = new Map((hierarchy && hierarchy.territories ? hierarchy.territories : []).map((t) => [t.sap_code, t]));
    for (const ym of Object.keys(bundle.months || {})) {
      const rules = rulesMap[ym] || {};
      const rows = [];
      const terrs = bundle.months[ym].territories || {};
      for (const sap of Object.keys(terrs)) {
        const rec = terrs[sap];
        if ((rec.b || 0) <= 0 && (rec.s || 0) <= 0) continue;
        const ev = evalCriteria(rec, rules, hMap.get(sap));
        rows.push({
          sap,
          ach: rec.ach || 0,
          p_ach: rec.p_ach != null ? rec.p_ach : (rec.ach || 0),
          emp_pct: rec.emp_pct || 0,
          gr_pct: rec.gr_pct || 0,
          clr_days: rec.clr_days || 0,
          streak: rec.streak || 0,
          best_streak: rec.best_streak || 0,
          ct: rec.ct || 0,
          ce: rec.ce || 0,
          cu: rec.cu || 0,
          cov_pct: rec.cov_pct || 0,
          award_met: ev.met,
          award_hits: ev.hits,
          award_total: ev.total
        });
      }
      rows.sort((a, b) => (b.p_ach - a.p_ach) || (b.emp_pct - a.emp_pct) || (b.clr_days - a.clr_days));
      out[ym] = rows;
    }
    return out;
  }

  function filterAllowedTerritories(auth, hierarchy, bundle, config) {
    const role = auth.role;
    const target = String(auth.target_sap || '');
    const allowed = new Set();
    for (const t of hierarchy.territories || []) {
      if (role === 'admin') allowed.add(t.sap_code);
      else if (role === 'dh' && t.division_sap === target) allowed.add(t.sap_code);
      else if (role === 'zh' && t.zone_sap === target) allowed.add(t.sap_code);
      else if (role === 'rh' && t.region_sap === target) allowed.add(t.sap_code);
      else if (role === 'mio' && t.sap_code === target) allowed.add(t.sap_code);
    }
    const months = {};
    for (const ym of Object.keys(bundle.months || {})) {
      const src = bundle.months[ym];
      const filt = {};
      for (const sap of Object.keys(src.territories || {})) {
        if (allowed.has(sap)) filt[sap] = src.territories[sap];
      }
      months[ym] = { calendar: src.calendar, territories: filt };
    }
    const res = { months };
    if (role === 'admin') res.budgets_2027 = config.budgets_2027 || {};
    return res;
  }

  const StaticCache = { hierarchy: null, config: null, bundle: null };

  const Adapter = {
    isStatic: () => Boolean(global.EXIUM_STATIC_MODE),
    getCloudUrl: () => localStorage.getItem(CLOUD_URL_KEY) || global.EXIUM_DEFAULT_CLOUD_URL || '',
    setCloudUrl: (u) => { localStorage.setItem(CLOUD_URL_KEY, (u || '').trim()); },
    evalCriteria,
    computeWorkingCalendarJS,

    async bootstrap() {
      if (!this.isStatic()) {
        const res = await fetch('/api/bootstrap', { cache: 'no-store' });
        const data = await res.json();
        if (!data.ok) throw new Error(data.error || 'Bootstrap failed');
        let scoped = null;
        if (data.session) {
          const sres = await fetch('/api/scoped', { cache: 'no-store' });
          const sdata = await sres.json();
          if (sdata.ok) scoped = sdata.scoped;
        }
        return { ...data, scoped };
      }

      const ts = Date.now();
      const [hRes, cRes, bRes] = await Promise.all([
        fetch(`data/hierarchy.json?t=${ts}`, { cache: 'no-store' }),
        fetch(`data/app_config.json?t=${ts}`, { cache: 'no-store' }),
        fetch(`data/sales_bundle.json?t=${ts}`, { cache: 'no-store' })
      ]);
      const hierarchy = await hRes.json();
      const config = await cRes.json();
      const bundle = await bRes.json();

      // Merge cloud GAS config if configured
      const cloudUrl = this.getCloudUrl();
      if (cloudUrl) {
        try {
          const gres = await fetch(`${cloudUrl}?action=getConfig&t=${Date.now()}`);
          const gdata = await gres.json();
          if (gdata && gdata.ok && gdata.config) Object.assign(config, gdata.config);
        } catch (_) {}
      }
      // Merge local browser override (for standalone/offline testing on GitHub Pages)
      try {
        const ov = JSON.parse(localStorage.getItem(CFG_OVERRIDE_KEY) || 'null');
        if (ov && typeof ov === 'object') Object.assign(config, ov);
      } catch (_) {}

      reapplyConfigLocal(hierarchy, bundle, config);
      StaticCache.hierarchy = hierarchy;
      StaticCache.config = config;
      StaticCache.bundle = bundle;

      const calendars = {};
      for (const ym of Object.keys(bundle.months || {})) calendars[ym] = bundle.months[ym].calendar;
      const leaderboard = buildLeaderboard(bundle, config, hierarchy);

      let savedSession = null;
      let scoped = null;
      try {
        savedSession = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
        if (savedSession && savedSession.role) {
          scoped = filterAllowedTerritories(savedSession, hierarchy, bundle, config);
        }
      } catch (_) { savedSession = null; }

      return {
        ok: true,
        config,
        meta: bundle.meta,
        hierarchy,
        calendars,
        leaderboard,
        sync_state: { running: false, last_error: '' },
        session: savedSession,
        scoped
      };
    },

    async login(role, targetSap, pin) {
      if (!this.isStatic()) {
        const res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role, target_sap: targetSap, pin })
        });
        return await res.json();
      }

      const h = StaticCache.hierarchy;
      const cleanPin = String(pin || '').trim();
      let auth = null;
      if (role === 'admin') {
        const digest = await sha256Hex(`EXIUM_SALES:ADMIN:NATIONAL:${cleanPin}`);
        if (digest !== h.admin_hash) return { ok: false, error: 'Invalid credentials' };
        auth = {
          role: 'admin', target_sap: 'ADMIN', name: 'National Admin',
          title: 'Exium MUPS', sap_pic: '', has_pic: false, _pin_hash: digest
        };
      } else {
        const bucketMap = { dh: 'divisions', zh: 'zones', rh: 'regions', mio: 'territories' };
        const rec = (h[bucketMap[role]] || []).find((x) => String(x.sap_code) === String(targetSap));
        if (!rec) return { ok: false, error: 'Account not found' };
        const digest = await sha256Hex(`EXIUM_SALES:${role.toUpperCase()}:${targetSap}:${cleanPin}`);
        if (digest !== rec.pin_hash) return { ok: false, error: 'Invalid PIN' };
        auth = role === 'mio'
          ? { role, target_sap: targetSap, name: rec.mio_name || rec.name, title: `${rec.name} (${rec.code})`, sap_pic: rec.mio_sap || '', has_pic: Boolean(rec.has_pic) }
          : { role, target_sap: targetSap, name: rec.head_name || rec.name, title: rec.name, sap_pic: rec.head_sap || '', has_pic: Boolean(rec.has_pic) };
      }

      sessionStorage.setItem(SESSION_KEY, JSON.stringify(auth));
      const scoped = filterAllowedTerritories(auth, h, StaticCache.bundle, StaticCache.config);
      return { ok: true, session: auth, scoped };
    },

    async logout() {
      sessionStorage.removeItem(SESSION_KEY);
      if (!this.isStatic()) {
        await fetch('/api/logout', { method: 'POST' });
      }
      return { ok: true };
    },

    async saveAdminConfig(patch, adminPinHash) {
      if (!this.isStatic()) {
        const res = await fetch('/api/admin/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch)
        });
        return await res.json();
      }

      Object.assign(StaticCache.config, patch);
      localStorage.setItem(CFG_OVERRIDE_KEY, JSON.stringify(StaticCache.config));
      reapplyConfigLocal(StaticCache.hierarchy, StaticCache.bundle, StaticCache.config);

      const cloudUrl = this.getCloudUrl();
      if (cloudUrl) {
        try {
          await fetch(cloudUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'saveConfig', admin_auth: adminPinHash || StaticCache.hierarchy.admin_hash, config: patch })
          });
        } catch (_) {}
      }

      const auth = JSON.parse(sessionStorage.getItem(SESSION_KEY) || '{}');
      return {
        ok: true,
        config: StaticCache.config,
        scoped: filterAllowedTerritories(auth, StaticCache.hierarchy, StaticCache.bundle, StaticCache.config),
        leaderboard: buildLeaderboard(StaticCache.bundle, StaticCache.config, StaticCache.hierarchy)
      };
    },

    async upload2027Workbook(file) {
      if (!this.isStatic()) {
        const fd = new FormData();
        fd.append('file', file);
        const res = await fetch('/api/admin/upload_2027_budgets', { method: 'POST', body: fd });
        return await res.json();
      }
      if (!global.XLSX) return { ok: false, error: 'Excel parser unavailable' };
      const buf = await file.arrayBuffer();
      const wb = global.XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = global.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      if (!rows.length) return { ok: false, error: 'Empty workbook' };
      const hdr = rows[0].map((c) => String(c || '').trim());
      const sapIdx = hdr.findIndex((h) => ['sapareacode', 'sapcode', 'sap'].includes(h.toLowerCase().replace(/\s+/g, '')));
      if (sapIdx < 0) return { ok: false, error: 'Missing SAPAreaCode column' };

      const ymCols = {};
      hdr.forEach((h, i) => { if (/^2027-(0[1-9]|1[0-2])$/.test(h)) ymCols[h] = i; });
      const monthsList = Object.keys(ymCols);
      if (!monthsList.length) return { ok: false, error: 'No 2027-01..2027-12 columns found' };

      const budgets = { ...(StaticCache.config.budgets_2027 || {}) };
      monthsList.forEach((ym) => { if (!budgets[ym]) budgets[ym] = {}; });
      let updated = 0;
      for (let r = 1; r < rows.length; r++) {
        const rawSap = rows[r][sapIdx];
        if (rawSap === '' || rawSap == null) continue;
        const sap = String(Math.round(Number(rawSap)) || String(rawSap).trim());
        for (const ym of monthsList) {
          const val = rows[r][ymCols[ym]];
          if (val === '' || val == null) continue;
          const num = Math.round(Number(val) * 100) / 100;
          if (!Number.isNaN(num) && num >= 0) {
            budgets[ym][sap] = num;
            updated++;
          }
        }
      }
      const saveRes = await this.saveAdminConfig({ budgets_2027: budgets });
      return { ...saveRes, months: monthsList, updated_cells: updated };
    },

    download2027Template() {
      const url = this.isStatic() ? 'data/Exium_2027_Monthly_Budgets_Template.xlsx' : '/api/admin/download_2027_template';
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Exium_2027_Monthly_Budgets_Template.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
    },

    async triggerSyncNow() {
      if (!this.isStatic()) {
        const res = await fetch('/api/admin/sync_now', { method: 'POST' });
        return await res.json();
      }
      return { ok: true, reloaded: true };
    }
  };

  global.ExiumAdapter = Adapter;
})(window);
