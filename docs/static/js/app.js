/* Exium MUPS Budget and Sales — Main Application Controller */
(function (global) {
  'use strict';

  const MONTHS_2027 = Array.from({ length: 12 }, (_, i) => `2027-${String(i + 1).padStart(2, '0')}`);
  const AWARD_METRICS = [
    { id: 'p_ach_pct', label: 'Prorata Ach %' },
    { id: 'ach_pct', label: 'Full Month Ach %' },
    { id: 'emp_share_pct', label: 'Exium MUPS (EMP) Share %' },
    { id: 'growth_val', label: 'Growth vs Last Month (BDT)' },
    { id: 'growth_pct', label: 'Growth vs Last Month %' },
    { id: 'days_cleared', label: 'Daily Requirement Cleared Days' },
    { id: 'streak', label: 'Current Daily Streak' },
    { id: 'best_streak', label: 'Best Monthly Streak' },
    { id: 'cov_pct', label: 'Exium Doctor Coverage %' },
    { id: 'calls_exium', label: 'Exium Calls (MTD)' },
    { id: 'calls_total', label: 'Total Calls (MTD)' },
    { id: 'calls_p1', label: '1st Position (P1) Calls' },
    { id: 'doc_exium', label: 'Exium Mapped Doctors' },
    { id: 'sales', label: 'Total Exium Sales (BDT)' },
    { id: 'emp_sales', label: 'Total MUPS Sales (BDT)' }
  ];

  const State = {
    boot: null,
    scoped: null,
    selectedMonth: '',
    activeTab: 'main',
    simToday: 0,
    selectedDayIdx: -1,
    loginRole: 'mio',
    selectedSap: '',
    lbFilterDiv: '',
    lbFilterZone: '',
    lbFilterReg: '',
    lbSearch: '',
    lbSort: 'p_ach',
    lbLimit: 50,
    teamSearch: '',
    teamFilterSub: '',
    adminAwardMonth: '2026-12',
    adminCalMonth: '2026-12',
    celebratedOnce: false
  };

  const Maps = {
    divBySap: new Map(),
    zoneBySap: new Map(),
    regBySap: new Map(),
    terrBySap: new Map()
  };

  function $(id) { return document.getElementById(id); }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtBDT(n) {
    const num = Number(n || 0);
    if (!Number.isFinite(num)) return '0';
    return Math.round(num).toLocaleString('en-IN');
  }

  function fmtCompact(n) {
    const num = Number(n || 0);
    const abs = Math.abs(num);
    if (abs >= 1e7) return (num / 1e7).toFixed(2) + ' Cr';
    if (abs >= 1e5) return (num / 1e5).toFixed(2) + ' L';
    if (abs >= 1e3) return (num / 1e3).toFixed(1) + 'k';
    return String(Math.round(num));
  }

  function fmtMonthLabel(ym) {
    const [yr, mo] = ym.split('-').map(Number);
    return new Date(yr, mo - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
  }

  function initials(name) {
    const clean = String(name || 'EX').replace(/^(Mr\.|Ms\.|Mrs\.|Md\.|Dr\.)\s+/i, '').trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    if (!parts.length) return 'EX';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function renderAvatar(sap, hasPic, name, sizeClass) {
    const cls = sizeClass || 'avatar-md';
    const ini = esc(initials(name));
    if (hasPic && sap) {
      const src = `static/pic/${encodeURIComponent(sap)}.jpg`;
      return `
        <img src="${src}" alt="${esc(name)}" class="avatar ${cls}" loading="lazy"
             onerror="this.classList.add('hidden');this.nextElementSibling.classList.remove('hidden');" />
        <div class="avatar-fallback ${cls} hidden">${ini}</div>
      `;
    }
    return `<div class="avatar-fallback ${cls}">${ini}</div>`;
  }

  function showToast(msg) {
    const el = $('toastBanner');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  function indexHierarchy(h) {
    Maps.divBySap.clear(); Maps.zoneBySap.clear(); Maps.regBySap.clear(); Maps.terrBySap.clear();
    (h.divisions || []).forEach((d) => Maps.divBySap.set(d.sap_code, d));
    (h.zones || []).forEach((z) => Maps.zoneBySap.set(z.sap_code, z));
    (h.regions || []).forEach((r) => Maps.regBySap.set(r.sap_code, r));
    (h.territories || []).forEach((t) => Maps.terrBySap.set(t.sap_code, t));
  }

  function getActiveCalendar(ym) {
    const calMap = State.boot.calendars || {};
    if (calMap[ym]) return calMap[ym];
    const [yr, mo] = ym.split('-').map(Number);
    const ex = new Set((State.boot.config && State.boot.config.excluded_holidays) || []);
    return global.ExiumAdapter.computeWorkingCalendarJS(yr, mo, 0, ex);
  }

  function populateMonthDropdown() {
    const sel = $('monthSelect');
    const existing = new Set(Object.keys(State.boot.calendars || {}));
    MONTHS_2027.forEach((m) => existing.add(m));
    const sorted = Array.from(existing).sort();
    sel.innerHTML = sorted.map((ym) => `<option value="${ym}">${fmtMonthLabel(ym)}</option>`).join('');
    if (!State.selectedMonth || !existing.has(State.selectedMonth)) {
      State.selectedMonth = (State.boot.meta && State.boot.meta.active_ym) || sorted[0];
    }
    sel.value = State.selectedMonth;
  }

  function updateHeaderBar() {
    const cfg = State.boot.config || {};
    const meta = State.boot.meta || {};
    const title = cfg.app_title || 'Exium MUPS Budget and Sales';
    $('appTitleText').textContent = title;
    document.title = title;

    $('lastUpdatedPill').textContent = meta.last_updated_display ? `Updated: ${meta.last_updated_display}` : 'Ready';
    const cal = getActiveCalendar(State.selectedMonth);
    $('workingDaysPill').textContent = `${cal.elapsed_working_days}/${cal.total_working_days} Working Days (Fri Off)`;
    $('autoSyncPill').textContent = `Auto ${meta.sync_interval_hours || 2}h`;

    const sess = State.boot.session;
    const chip = $('userChip');
    if (sess && sess.role) {
      chip.innerHTML = `${renderAvatar(sess.sap_pic, sess.has_pic, sess.name, 'avatar-sm')}<span class="user-chip-txt">${esc(sess.name)}</span>`;
      chip.classList.remove('hidden');
      $('openLoginBtn').classList.add('hidden');
      $('logoutBtn').classList.remove('hidden');
      renderWorkspaceTabs(sess.role);
    } else {
      chip.classList.add('hidden');
      $('openLoginBtn').classList.remove('hidden');
      $('logoutBtn').classList.add('hidden');
      $('workspaceTabs').classList.add('hidden');
    }
  }

  function renderWorkspaceTabs(role) {
    const nav = $('workspaceTabs');
    let tabs = [];
    if (role === 'mio') tabs = [{ id: 'main', label: 'My Sales' }, { id: 'leaderboard', label: 'Leaderboard' }];
    else if (role === 'rh') tabs = [{ id: 'main', label: 'My Region' }, { id: 'leaderboard', label: 'Leaderboard' }];
    else if (role === 'zh') tabs = [{ id: 'main', label: 'My Zone' }, { id: 'leaderboard', label: 'Leaderboard' }];
    else if (role === 'dh') tabs = [{ id: 'main', label: 'My Division' }, { id: 'leaderboard', label: 'Leaderboard' }];
    else if (role === 'admin') {
      tabs = [
        { id: 'main', label: 'National Overview' },
        { id: 'leaderboard', label: 'Leaderboard' },
        { id: 'controls', label: 'Controls & 2027 Budgets' }
      ];
    }
    if (!tabs.some((t) => t.id === State.activeTab)) State.activeTab = tabs[0].id;
    nav.innerHTML = tabs.map((t) =>
      `<button type="button" class="ws-tab ${State.activeTab === t.id ? 'active' : ''}" data-tab="${t.id}">${esc(t.label)}</button>`
    ).join('');
    nav.classList.remove('hidden');
    nav.querySelectorAll('.ws-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        State.activeTab = btn.dataset.tab;
        renderWorkspaceTabs(role);
        renderCurrentView();
      });
    });
  }

  function renderCurrentView() {
    updateHeaderBar();
    const sess = State.boot.session;
    const main = $('mainContent');

    if (!sess || !sess.role) {
      main.innerHTML = renderPublicLeaderboardSection(true);
      bindLeaderboardEvents();
      return;
    }

    if (State.activeTab === 'leaderboard') {
      main.innerHTML = renderPublicLeaderboardSection(false);
      bindLeaderboardEvents();
      return;
    }

    if (sess.role === 'mio') {
      main.innerHTML = renderMioDashboard();
      bindMioEvents();
      return;
    }

    if (sess.role === 'admin' && State.activeTab === 'controls') {
      main.innerHTML = renderAdminControls();
      bindAdminEvents();
      return;
    }

    if (['rh', 'zh', 'dh', 'admin'].includes(sess.role)) {
      main.innerHTML = renderLeaderDashboard(sess);
      bindLeaderEvents(sess);
    }
  }

  /* ==================== LANDING & SHARED LEADERBOARD ==================== */
  function hasAwardConfigured(rules) {
    return Boolean(rules && rules.criteria && rules.criteria.length > 0);
  }

  function getFilteredLeaderboard() {
    const raw = (State.boot.leaderboard && State.boot.leaderboard[State.selectedMonth]) || [];
    const sess = State.boot.session;
    const isMioTop50Cap = Boolean(sess && sess.role === 'mio');
    // For MIO national view: cap at Top 50 Nationally first unless filtering/searching inside Top 50
    const pool = isMioTop50Cap && !State.lbFilterDiv && !State.lbFilterZone && !State.lbFilterReg
      ? raw.slice(0, 50)
      : raw;

    const q = State.lbSearch.trim().toLowerCase();
    const list = [];
    for (let i = 0; i < pool.length; i++) {
      const r = pool[i];
      const origIdx = isMioTop50Cap && !State.lbFilterDiv && !State.lbFilterZone && !State.lbFilterReg ? i : raw.indexOf(r);
      const t = Maps.terrBySap.get(r.sap);
      if (!t) continue;
      if (State.lbFilterDiv && t.division_sap !== State.lbFilterDiv) continue;
      if (State.lbFilterZone && t.zone_sap !== State.lbFilterZone) continue;
      if (State.lbFilterReg && t.region_sap !== State.lbFilterReg) continue;
      if (q) {
        const hay = `${t.sap_code} ${t.code} ${t.name} ${t.mio_name} ${t.mio_sap}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      list.push({ ...r, t, natRank: (origIdx >= 0 ? origIdx : i) + 1 });
    }
    const s = State.lbSort;
    if (s === 'ach') list.sort((a, b) => (b.ach - a.ach) || (b.emp_pct - a.emp_pct));
    else if (s === 'emp_pct') list.sort((a, b) => (b.emp_pct - a.emp_pct) || (b.p_ach - a.p_ach));
    else if (s === 'cov_pct') list.sort((a, b) => ((b.cov_pct || 0) - (a.cov_pct || 0)) || ((b.ce || 0) - (a.ce || 0)));
    else if (s === 'streak') list.sort((a, b) => (b.streak - a.streak) || (b.clr_days - a.clr_days) || (b.p_ach - a.p_ach));
    else if (s === 'clr_days') list.sort((a, b) => (b.clr_days - a.clr_days) || (b.p_ach - a.p_ach));
    else if (s === 'award') list.sort((a, b) => (Number(b.award_met) - Number(a.award_met)) || (b.award_hits - a.award_hits) || (b.p_ach - a.p_ach));
    return isMioTop50Cap ? list.slice(0, 50) : list;
  }

  function renderPublicLeaderboardSection(isLanding) {
    const rawAll = (State.boot.leaderboard && State.boot.leaderboard[State.selectedMonth]) || [];
    const cal = getActiveCalendar(State.selectedMonth);
    const rules = (State.boot.config.award_rules && State.boot.config.award_rules[State.selectedMonth]) || {};
    const awardOn = hasAwardConfigured(rules);
    const filtered = getFilteredLeaderboard();
    const h = State.boot.hierarchy;
    const sess = State.boot.session;
    const isMio = Boolean(sess && sess.role === 'mio');

    const getPaceVal = (x) => (x.p_ach != null ? x.p_ach : x.ach);
    const avgAch = rawAll.length ? (rawAll.reduce((acc, x) => acc + getPaceVal(x), 0) / rawAll.length).toFixed(1) : '0.0';
    const onTrackCount = rawAll.filter((x) => getPaceVal(x) >= 100).length;
    const awardCount = awardOn ? rawAll.filter((x) => x.award_met).length : 0;

    const top3 = filtered.slice(0, 3);
    const sessSap = isMio ? sess.target_sap : '';

    const podiumHtml = top3.length
      ? `<div class="podium-grid">${top3.map((item, idx) => {
          const rankNum = idx + 1;
          const reg = Maps.regBySap.get(item.t.region_sap);
          const div = Maps.divBySap.get(item.t.division_sap);
          const pa = getPaceVal(item);
          return `
            <div class="podium-card podium-rank-${rankNum}">
              <span class="rank-crown rank-${rankNum}-badge">#${rankNum} ${rankNum === 1 ? 'Leader' : rankNum === 2 ? 'Runner-Up' : '3rd'}</span>
              ${renderAvatar(item.t.mio_sap, item.t.has_pic, item.t.mio_name || item.t.name, rankNum === 1 ? 'avatar-xl' : 'avatar-lg')}
              <div class="podium-name">${esc(item.t.mio_name || item.t.name)}</div>
              <div class="podium-loc">${esc(item.t.name)} (${esc(item.t.code)})</div>
              <div class="podium-loc">${esc(reg ? reg.name : '')}${div ? ' • ' + esc(div.name) : ''}</div>
              <div class="podium-ach">${pa.toFixed(1)}%</div>
              <div class="podium-pills">
                <span class="chip chip-blue">MUPS ${item.emp_pct.toFixed(1)}%</span>
                <span class="chip chip-green">${item.clr_days}d Cleared</span>
                <span class="chip chip-teal">${item.ce || 0} Calls</span>
                ${awardOn && item.award_met ? `<span class="chip chip-violet">${esc(rules.reward_label || 'Award Met')}</span>` : ''}
              </div>
            </div>
          `;
        }).join('')}</div>`
      : `<div class="card"><span class="chip chip-gray">${fmtMonthLabel(State.selectedMonth)} sales data pending sync</span></div>`;

    const divOpts = [`<option value="">All Divisions</option>`]
      .concat((h.divisions || []).map((d) => `<option value="${d.sap_code}" ${State.lbFilterDiv === d.sap_code ? 'selected' : ''}>${esc(d.name)}</option>`)).join('');
    const zones = (h.zones || []).filter((z) => !State.lbFilterDiv || z.division_sap === State.lbFilterDiv);
    const zoneOpts = [`<option value="">All Zones</option>`]
      .concat(zones.map((z) => `<option value="${z.sap_code}" ${State.lbFilterZone === z.sap_code ? 'selected' : ''}>${esc(z.name)}</option>`)).join('');
    const regs = (h.regions || []).filter((r) => (!State.lbFilterDiv || r.division_sap === State.lbFilterDiv) && (!State.lbFilterZone || r.zone_sap === State.lbFilterZone));
    const regOpts = [`<option value="">All Regions</option>`]
      .concat(regs.map((r) => `<option value="${r.sap_code}" ${State.lbFilterReg === r.sap_code ? 'selected' : ''}>${esc(r.name)}</option>`)).join('');

    const capLimit = isMio || isLanding ? Math.min(50, State.lbLimit) : State.lbLimit;
    const visibleRows = filtered.slice(0, capLimit);
    const rowsHtml = visibleRows.map((item, idx) => {
      const reg = Maps.regBySap.get(item.t.region_sap);
      const div = Maps.divBySap.get(item.t.division_sap);
      const isSelf = sessSap && sessSap === item.sap;
      const pa = getPaceVal(item);
      return `
        <tr class="${isSelf ? 'is-self' : ''}">
          <td><strong>#${idx + 1}</strong><div class="member-sub">Nat #${item.natRank}</div></td>
          <td>
            <div class="member-cell">
              ${renderAvatar(item.t.mio_sap, item.t.has_pic, item.t.mio_name || item.t.name, 'avatar-md')}
              <div>
                <div class="member-title">${esc(item.t.mio_name || item.t.name)} ${isSelf ? '<span class="chip chip-blue">You</span>' : ''}</div>
                <div class="member-sub">${esc(item.t.name)} (${esc(item.t.code)})</div>
              </div>
            </div>
          </td>
          <td><div>${esc(reg ? reg.name : '')}</div><div class="member-sub">${esc(div ? div.name : '')}</div></td>
          <td>
            <strong>${pa.toFixed(1)}%</strong>
            <div class="progress-track" style="width:96px;margin-top:4px;"><div class="progress-fill ${pa >= 100 ? 'emerald' : pa >= 60 ? '' : 'amber'}" style="width:${Math.min(100, pa)}%"></div></div>
          </td>
          <td><span class="chip chip-teal">${item.emp_pct.toFixed(1)}%</span></td>
          <td><strong>${item.ce || 0}</strong> <small style="color:var(--ink-muted)">(${(item.cov_pct || 0).toFixed(0)}%)</small></td>
          <td><strong>${item.clr_days}</strong> / ${cal.elapsed_working_days}</td>
          <td>${item.streak > 0 ? `<span class="chip chip-amber">${item.streak}d</span>` : '<span class="chip chip-gray">0d</span>'}</td>
          ${awardOn ? `<td>${item.award_met
            ? `<span class="chip chip-green">${esc(rules.reward_label || 'Qualified')}</span>`
            : `<span class="chip chip-gray">${item.award_hits}/${item.award_total}</span>`}</td>` : ''}
        </tr>
      `;
    }).join('');

    let selfPinHtml = '';
    if (isMio) {
      const myNatIdx = rawAll.findIndex((r) => r.sap === sessSap);
      if (myNatIdx >= 50) {
        const myRow = rawAll[myNatIdx];
        const myT = Maps.terrBySap.get(sessSap);
        selfPinHtml = `
          <div class="self-rank-bar">
            <div style="display:flex;align-items:center;gap:10px;">
              ${renderAvatar(myT ? myT.mio_sap : '', myT && myT.has_pic, (myT && myT.mio_name) || sess.name, 'avatar-md')}
              <div>
                <strong>Your National Rank: #${myNatIdx + 1} / ${rawAll.length}</strong>
                <div class="member-sub">${esc(myT ? `${myT.name} (${myT.code})` : sess.title)}</div>
              </div>
            </div>
            <div class="meta-pills">
              <span class="chip chip-blue">Prorata ${getPaceVal(myRow).toFixed(1)}%</span>
              <span class="chip chip-teal">MUPS ${myRow.emp_pct.toFixed(1)}%</span>
              <span class="chip chip-green">${myRow.clr_days}d Cleared</span>
            </div>
          </div>
        `;
      }
    }

    const canExpand = !isMio && !isLanding && filtered.length > capLimit;

    return `
      ${isLanding ? `
        <section class="pulse-grid">
          <div class="kpi-card">
            <span class="kpi-label">Avg Prorata Ach %</span>
            <span class="kpi-val">${avgAch}%</span>
            <span class="kpi-sub">${rawAll.length.toLocaleString()} Active Territories</span>
          </div>
          <div class="kpi-card accent-emerald">
            <span class="kpi-label">100%+ On Pace</span>
            <span class="kpi-val">${onTrackCount}</span>
            <span class="kpi-sub">${fmtMonthLabel(State.selectedMonth)}</span>
          </div>
          <div class="kpi-card accent-violet">
            <span class="kpi-label">${awardOn ? esc(rules.award_title) : 'Top Leaderboard'}</span>
            <span class="kpi-val">${awardOn ? awardCount : 'Top 50'}</span>
            <span class="kpi-sub">${awardOn ? esc(rules.reward_label || 'Criteria Met') : 'Prorata Ranking'}</span>
          </div>
          <div class="kpi-card accent-amber">
            <span class="kpi-label">Working Calendar</span>
            <span class="kpi-val">${cal.elapsed_working_days} / ${cal.total_working_days}</span>
            <span class="kpi-sub">${cal.remaining_working_days} Days Remaining</span>
          </div>
        </section>
      ` : ''}

      <section class="card">
        <div class="card-head">
          <h2 class="card-title">Top Performers — ${fmtMonthLabel(State.selectedMonth)}</h2>
          <div class="meta-pills">
            ${awardOn ? `<span class="chip chip-violet">${esc(rules.award_title)}</span>` : ''}
            <span class="chip chip-blue">${isMio || isLanding ? 'Top 50 View' : `${filtered.length.toLocaleString()} Territories`}</span>
          </div>
        </div>
        ${podiumHtml}
      </section>

      <section class="card">
        <div class="card-head">
          <h2 class="card-title">Leaderboard ${isMio || isLanding ? '(Top 50)' : ''}</h2>
          <span class="chip chip-gray">${visibleRows.length} ${isMio || isLanding ? 'shown' : `of ${filtered.length}`}</span>
        </div>
        <div class="filter-bar">
          ${!isMio ? `
            <select id="lbDivSel" class="ctrl-select">${divOpts}</select>
            <select id="lbZoneSel" class="ctrl-select">${zoneOpts}</select>
            <select id="lbRegSel" class="ctrl-select">${regOpts}</select>
          ` : ''}
          <select id="lbSortSel" class="ctrl-select">
            <option value="p_ach" ${State.lbSort === 'p_ach' ? 'selected' : ''}>Sort: Prorata Ach %</option>
            <option value="ach" ${State.lbSort === 'ach' ? 'selected' : ''}>Sort: Full Month Ach %</option>
            <option value="emp_pct" ${State.lbSort === 'emp_pct' ? 'selected' : ''}>Sort: MUPS Share %</option>
            <option value="cov_pct" ${State.lbSort === 'cov_pct' ? 'selected' : ''}>Sort: Doctor Coverage %</option>
            <option value="streak" ${State.lbSort === 'streak' ? 'selected' : ''}>Sort: Daily Streak</option>
            <option value="clr_days" ${State.lbSort === 'clr_days' ? 'selected' : ''}>Sort: Days Cleared</option>
            ${awardOn ? `<option value="award" ${State.lbSort === 'award' ? 'selected' : ''}>Sort: Award Status</option>` : ''}
          </select>
          <input id="lbSearchInput" class="ctrl-input" style="max-width:240px;" type="text" placeholder="Search SAP / Territory / MIO..." value="${esc(State.lbSearch)}" />
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Rank</th><th>MIO & Territory</th><th>Region / Division</th><th>Prorata Ach %</th>
                <th>MUPS %</th><th>Calls (Cov)</th><th>Cleared</th><th>Streak</th>${awardOn ? '<th>Award</th>' : ''}
              </tr>
            </thead>
            <tbody>${rowsHtml || `<tr><td colspan="${awardOn ? 9 : 8}" style="text-align:center;padding:24px;">No matching records</td></tr>`}</tbody>
          </table>
        </div>
        ${selfPinHtml}
        ${canExpand ? `<div style="margin-top:12px;text-align:center;"><button id="lbMoreBtn" class="btn btn-soft" type="button">Show More (${filtered.length - capLimit} remaining)</button></div>` : ''}
      </section>
    `;
  }

  function bindLeaderboardEvents() {
    if ($('lbDivSel')) $('lbDivSel').addEventListener('change', (e) => { State.lbFilterDiv = e.target.value; State.lbFilterZone = ''; State.lbFilterReg = ''; State.lbLimit = 50; renderCurrentView(); });
    if ($('lbZoneSel')) $('lbZoneSel').addEventListener('change', (e) => { State.lbFilterZone = e.target.value; State.lbFilterReg = ''; State.lbLimit = 50; renderCurrentView(); });
    if ($('lbRegSel')) $('lbRegSel').addEventListener('change', (e) => { State.lbFilterReg = e.target.value; State.lbLimit = 50; renderCurrentView(); });
    if ($('lbSortSel')) $('lbSortSel').addEventListener('change', (e) => { State.lbSort = e.target.value; renderCurrentView(); });
    if ($('lbSearchInput')) $('lbSearchInput').addEventListener('input', (e) => { State.lbSearch = e.target.value; renderCurrentView(); const el = $('lbSearchInput'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
    if ($('lbMoreBtn')) $('lbMoreBtn').addEventListener('click', () => { State.lbLimit += 100; renderCurrentView(); });
  }

  /* ==================== SVG CHART RENDERERS (LINE + BAR + TRACK + DIAL) ==================== */
  function renderTrajectoryLineSvg(cal, dailySales, fullBudget, latestPosted) {
    const days = cal.all_days || [];
    if (!days.length) return '';
    const W = 560, H = 200, PL = 46, PR = 14, PT = 14, PB = 26;
    const iw = W - PL - PR, ih = H - PT - PB;
    const totW = Math.max(cal.total_working_days, 1);
    const stepW = fullBudget / totW;

    let cumActual = 0, wIdx = 0;
    const actualPts = [];
    const targetPts = [];
    let maxY = Math.max(fullBudget, 10);

    days.forEach((dm, i) => {
      const val = Number(dailySales[i] || 0);
      cumActual += val;
      if (dm.is_working) wIdx++;
      const tgtCum = stepW * wIdx;
      targetPts.push({ i, x: PL + (i / Math.max(days.length - 1, 1)) * iw, yVal: tgtCum, d: dm.day });
      if (dm.date <= latestPosted && latestPosted.startsWith(cal.ym + '-')) {
        maxY = Math.max(maxY, cumActual);
        actualPts.push({ i, x: PL + (i / Math.max(days.length - 1, 1)) * iw, yVal: cumActual, d: dm.day });
      }
    });

    const yPos = (v) => PT + ih - (v / maxY) * ih;
    const tgtPath = targetPts.map((p, idx) => `${idx ? 'L' : 'M'}${p.x.toFixed(1)},${yPos(p.yVal).toFixed(1)}`).join(' ');
    const actPath = actualPts.map((p, idx) => `${idx ? 'L' : 'M'}${p.x.toFixed(1)},${yPos(p.yVal).toFixed(1)}`).join(' ');
    const areaPath = actualPts.length
      ? `${actPath} L${actualPts[actualPts.length - 1].x.toFixed(1)},${(PT + ih).toFixed(1)} L${actualPts[0].x.toFixed(1)},${(PT + ih).toFixed(1)} Z`
      : '';

    const gridLines = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const y = yPos(maxY * f).toFixed(1);
      return `<line x1="${PL}" y1="${y}" x2="${W - PR}" y2="${y}" stroke="#e2e8f0" stroke-width="1" />
              <text x="${PL - 6}" y="${Number(y) + 4}" text-anchor="end" font-size="10" fill="#64748b" font-weight="600">${fmtCompact(maxY * f)}</text>`;
    }).join('');

    const xLabels = targetPts.filter((p, idx) => idx === 0 || idx === targetPts.length - 1 || p.d % 5 === 0).map((p) =>
      `<text x="${p.x.toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="#64748b" font-weight="700">${p.d}</text>`
    ).join('');

    const lastPt = actualPts[actualPts.length - 1];
    return `
      <svg viewBox="0 0 ${W} ${H}" class="chart-svg">
        <defs>
          <linearGradient id="actFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#2563eb" stop-opacity="0.22" />
            <stop offset="100%" stop-color="#2563eb" stop-opacity="0.02" />
          </linearGradient>
        </defs>
        ${gridLines}
        ${xLabels}
        <path d="${tgtPath}" fill="none" stroke="#6366f1" stroke-width="2" stroke-dasharray="5 4" />
        ${areaPath ? `<path d="${areaPath}" fill="url(#actFill)" />` : ''}
        ${actPath ? `<path d="${actPath}" fill="none" stroke="#2563eb" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />` : ''}
        ${lastPt ? `<circle cx="${lastPt.x.toFixed(1)}" cy="${yPos(lastPt.yVal).toFixed(1)}" r="5" fill="#059669" stroke="#fff" stroke-width="2" />` : ''}
      </svg>
    `;
  }

  function renderDailyBarSvg(cal, values, targetBaseline, latestPosted, barColorMode) {
    const days = cal.all_days || [];
    if (!days.length) return '';
    const W = 560, H = 200, PL = 42, PR = 12, PT = 14, PB = 26;
    const iw = W - PL - PR, ih = H - PT - PB;
    const maxV = Math.max(10, targetBaseline * 1.25, ...values.map((v) => Number(v || 0)));
    const slotW = iw / days.length;
    const barW = Math.max(4, slotW * 0.68);
    const yPos = (v) => PT + ih - (v / maxV) * ih;

    const gridLines = [0, 0.5, 1].map((f) => {
      const y = yPos(maxV * f).toFixed(1);
      return `<line x1="${PL}" y1="${y}" x2="${W - PR}" y2="${y}" stroke="#e2e8f0" stroke-width="1" />
              <text x="${PL - 6}" y="${Number(y) + 4}" text-anchor="end" font-size="10" fill="#64748b" font-weight="600">${barColorMode === 'calls' ? Math.round(maxV * f) : fmtCompact(maxV * f)}</text>`;
    }).join('');

    const bars = days.map((dm, i) => {
      const v = Number(values[i] || 0);
      const x = PL + i * slotW + (slotW - barW) / 2;
      const h = Math.max(v > 0 ? 3 : 0, (v / maxV) * ih);
      const y = PT + ih - h;
      let fill = '#cbd5e1';
      if (barColorMode === 'calls') fill = v > 0 ? '#0d9488' : '#e2e8f0';
      else if (!dm.is_working) fill = '#e2e8f0';
      else if (dm.date <= latestPosted && latestPosted.startsWith(cal.ym + '-')) {
        fill = v >= targetBaseline * 0.99 ? '#059669' : v > 0 ? '#f59e0b' : '#fda4af';
      }
      const lbl = (i === 0 || i === days.length - 1 || dm.day % 5 === 0)
        ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="#64748b" font-weight="700">${dm.day}</text>` : '';
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${fill}"><title>${dm.date}: ${barColorMode === 'calls' ? v + ' calls' : fmtBDT(v) + ' BDT'}</title></rect>${lbl}`;
    }).join('');

    const tgtLine = targetBaseline > 0
      ? `<line x1="${PL}" y1="${yPos(targetBaseline).toFixed(1)}" x2="${W - PR}" y2="${yPos(targetBaseline).toFixed(1)}" stroke="#2563eb" stroke-width="1.8" stroke-dasharray="4 3" />`
      : '';

    return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg">${gridLines}${bars}${tgtLine}</svg>`;
  }

  function renderHorizontalBarSvg(items) {
    const topItems = items.slice(0, 12);
    if (!topItems.length) return '';
    const rowH = 26, PT = 8, PB = 12, PL = 128, PR = 54, W = 580;
    const H = PT + PB + topItems.length * rowH;
    const maxVal = Math.max(100, ...topItems.map((x) => x.val));
    const iw = W - PL - PR;
    const rows = topItems.map((it, idx) => {
      const y = PT + idx * rowH;
      const bw = Math.max(2, (it.val / maxVal) * iw);
      const fill = it.val >= 100 ? '#059669' : it.val >= 75 ? '#2563eb' : '#f59e0b';
      const label = it.label.length > 18 ? it.label.slice(0, 17) + '…' : it.label;
      return `
        <text x="${PL - 8}" y="${y + 16}" text-anchor="end" font-size="11" fill="#334155" font-weight="700">${esc(label)}</text>
        <rect x="${PL}" y="${y + 5}" width="${iw}" height="14" rx="7" fill="#f1f5f9" />
        <rect x="${PL}" y="${y + 5}" width="${bw.toFixed(1)}" height="14" rx="7" fill="${fill}" />
        <text x="${PL + iw + 8}" y="${y + 16}" font-size="11" fill="#0f172a" font-weight="800">${it.val.toFixed(1)}%</text>
      `;
    }).join('');
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;">${rows}</svg>`;
  }

  /* ==================== MIO PERSONAL ENGAGING DASHBOARD ==================== */
  function emptyMonthRec(cal) {
    const len = (cal.all_days || []).length;
    return {
      b: 0, pb: 0, s: 0, pm: 0, es: 0, xs: 0, ach: 0, p_ach: 0, gap: 0,
      base_day: 0, next_day: 0, emp_pct: 0, gr_val: 0, gr_pct: 0,
      clr_days: 0, streak: 0, best_streak: 0,
      ct: 0, ce: 0, cp1: 0, cu: 0, cov_pct: 0,
      skus: [0, 0, 0, 0, 0], sku_buds: [0, 0, 0, 0, 0],
      daily: new Array(len).fill(0),
      daily_calls: new Array(len).fill(0)
    };
  }

  function renderMioDashboard() {
    const sess = State.boot.session;
    const sap = sess.target_sap;
    const t = Maps.terrBySap.get(sap);
    const reg = t ? Maps.regBySap.get(t.region_sap) : null;
    const div = t ? Maps.divBySap.get(t.division_sap) : null;
    const cal = getActiveCalendar(State.selectedMonth);
    const mObj = (State.scoped && State.scoped.months && State.scoped.months[State.selectedMonth]) || null;
    const rec = (mObj && mObj.territories && mObj.territories[sap]) || emptyMonthRec(cal);

    const rules = (State.boot.config.award_rules && State.boot.config.award_rules[State.selectedMonth]) || {};
    const awardOn = hasAwardConfigured(rules);
    const awardEval = global.ExiumAdapter.evalCriteria(rec, rules, t);

    const congratsCfg = State.boot.config.congrats_rules || {
      enabled: true,
      match_mode: 'ALL',
      criteria: [{ id: 'cg1', label: 'Full Month Budget Ach %', metric: 'ach_pct', op: '>=', target: 100 }]
    };
    const congratsEval = congratsCfg.enabled ? global.ExiumAdapter.evalCriteria(rec, congratsCfg, t) : { met: false };
    const canCelebrate = Boolean(congratsCfg.enabled && (congratsEval.met || (congratsCfg.unlock_on_award && awardOn && awardEval.met)));

    const lbRows = (State.boot.leaderboard && State.boot.leaderboard[State.selectedMonth]) || [];
    const natIdx = lbRows.findIndex((x) => x.sap === sap);
    const rankStr = natIdx >= 0 ? `#${natIdx + 1}` : '--';

    // Primary Budget & Ach for MIO = Prorata when elapsed > 0 and pb > 0, else Full Month
    const activeBud = rec.pb > 0 ? rec.pb : rec.b;
    const baseDay = rec.base_day || (cal.total_working_days > 0 ? rec.b / cal.total_working_days : 0);
    // Today requirement floored strictly at baseDay (never lower when >=100% or ahead, never negative)
    const todayBase = rec.b > 0 ? Math.max(baseDay, rec.next_day || baseDay) : 0;
    const simMax = Math.max(Math.round(todayBase * 2.5), Math.round(baseDay * 2.5), 40000);
    if (State.simToday > simMax) State.simToday = 0;

    const simSales = rec.s + State.simToday;
    const simProrataAch = activeBud > 0 ? (simSales / activeBud) * 100 : 0;
    const simFullAch = rec.b > 0 ? (simSales / rec.b) * 100 : 0;
    const simProrataBal = activeBud - simSales;
    const simRemFullGap = Math.max(0, rec.b - simSales);
    const futureAfterToday = Math.max(cal.remaining_working_days - 1, 0);
    const rawSimNext = futureAfterToday > 0 ? (simRemFullGap / futureAfterToday) : simRemFullGap;
    const simNextDay = rec.b > 0 ? Math.max(baseDay, rawSimNext) : 0;

    const ringRadius = 46;
    const ringCirc = 2 * Math.PI * ringRadius;
    const ringPct = Math.min(100, simProrataAch);
    const ringOffset = ringCirc * (1 - ringPct / 100);
    const ringColor = simProrataAch >= 100 ? '#059669' : simProrataAch >= 70 ? '#2563eb' : '#f59e0b';

    // Pace Track scale: 0%..150% so 100% Pace Flag sits cleanly at 66.7% of track width
    const trackScaleMax = 150;
    const trackFillPct = Math.min(100, Math.max(2, (simProrataAch / trackScaleMax) * 100));
    const flagLeftPct = (100 / trackScaleMax) * 100;
    const runnerAhead = simProrataAch >= 100;

    // Speedometer Run-Rate Dial: Actual Daily Avg vs Required Daily Rate
    const actualDailyAvg = cal.elapsed_working_days > 0 ? (simSales / cal.elapsed_working_days) : 0;
    const paceRatio = todayBase > 0 ? Math.min(2.0, actualDailyAvg / todayBase) : 0;
    const dialAngle = -90 + (paceRatio / 2.0) * 180; // -90deg (0x) .. 0deg (1.0x) .. +90deg (2.0x)

    const latestPosted = (State.boot.meta && State.boot.meta.latest_posted_date) || '';
    const activeDayIdx = cal.all_days.findIndex((d) => d.date > latestPosted && d.is_working);

    // Calendar working day cells: actual posted up to latestPosted, then required daily target (>= baseDay)
    let cumBefore = 0;
    let wPassed = 0;
    const totW = Math.max(cal.total_working_days, 1);
    const dayTiles = cal.all_days.map((dm, idx) => {
      const val = Number((rec.daily && rec.daily[idx]) || 0);
      let cls = 'day-cell ';
      let statusTxt = '';
      let reqAtDay = baseDay;
      if (!dm.is_working) {
        cls += 'off-day';
        statusTxt = dm.is_friday ? 'Fri Off' : 'Holiday';
      } else if (dm.date <= latestPosted && latestPosted.startsWith(State.selectedMonth + '-')) {
        const remAtDay = Math.max(totW - wPassed, 1);
        const rawReq = rec.b > 0 ? (rec.b - cumBefore) / remAtDay : 0;
        reqAtDay = rec.b > 0 ? Math.max(baseDay, rawReq) : 0;
        if (rec.b > 0 && val >= reqAtDay * 0.999) {
          cls += 'cleared-day'; statusTxt = 'Cleared';
        } else if (val > 0) {
          cls += 'partial-day'; statusTxt = 'Partial';
        } else {
          cls += 'zero-day'; statusTxt = '0';
        }
        wPassed++;
      } else if (idx === activeDayIdx) {
        cls += 'active-day';
        reqAtDay = todayBase;
        statusTxt = 'Today Target';
      } else {
        cls += 'future-day';
        reqAtDay = State.simToday > 0 ? simNextDay : todayBase;
        statusTxt = 'Projected Target';
      }
      cumBefore += val;
      const isPostedPeriod = dm.date <= latestPosted && latestPosted.startsWith(State.selectedMonth + '-');
      const dispAmt = dm.is_working
        ? (isPostedPeriod ? fmtCompact(val) : fmtCompact(reqAtDay))
        : (dm.is_friday ? 'OFF' : 'HOL');
      return `
        <div class="${cls}" data-day-idx="${idx}" title="${dm.date} (${dm.weekday || ''}) • ${statusTxt}">
          <span class="day-num">${dm.day}</span>
          <span class="day-amt">${dispAmt}</span>
        </div>
      `;
    }).join('');

    let selectedDayInfo = '';
    if (State.selectedDayIdx >= 0 && cal.all_days[State.selectedDayIdx]) {
      const dm = cal.all_days[State.selectedDayIdx];
      const dv = Number((rec.daily && rec.daily[State.selectedDayIdx]) || 0);
      const dc = Number((rec.daily_calls && rec.daily_calls[State.selectedDayIdx]) || 0);
      const showReq = dm.is_working && dm.date > latestPosted ? `Target: ${fmtBDT(State.simToday > 0 ? simNextDay : todayBase)} BDT` : `Posted: ${fmtBDT(dv)} BDT`;
      selectedDayInfo = `
        <div class="day-detail-strip">
          <span>${dm.date} (${dm.weekday || ''})</span>
          <span>${dm.is_working ? 'Working Day' : (dm.is_friday ? 'Friday (Off)' : 'Holiday (Off)')}</span>
          <span>${showReq}</span>
          <span>Calls: ${dc}</span>
        </div>
      `;
    }

    // Admin-configured Award criteria progress (hidden completely until Admin configures Award)
    const metricActual = {
      p_ach_pct: rec.p_ach != null ? rec.p_ach : rec.ach,
      ach_pct: rec.ach, emp_share_pct: rec.emp_pct, growth_val: rec.gr_val,
      growth_pct: rec.gr_pct, days_cleared: rec.clr_days, streak: rec.streak,
      best_streak: rec.best_streak, sales: rec.s, emp_sales: rec.es,
      calls_total: rec.ct || 0, calls_exium: rec.ce || 0, calls_p1: rec.cp1 || 0,
      calls_uniq: rec.cu || 0, cov_pct: rec.cov_pct || 0,
      doc_total: t ? (t.doc_total || 0) : 0, doc_exium: t ? (t.doc_exium || 0) : 0
    };
    const awardCardHtml = awardOn ? `
      <section class="card">
        <div class="card-head">
          <h2 class="card-title">${esc(rules.award_title || 'Monthly MIO Award')}</h2>
          <span class="chip ${awardEval.met ? 'chip-green' : 'chip-violet'}">${awardEval.met ? esc(rules.reward_label || 'Qualified') : `${awardEval.hits}/${awardEval.total} (${rules.match_mode || 'ALL'})`}</span>
        </div>
        <div class="rule-meter-list">
          ${(rules.criteria || []).map((c) => {
            const cur = Number(metricActual[c.metric] || 0);
            const tgt = Math.max(Number(c.target || 0), 0.0001);
            const pct = Math.min(100, Math.max(0, (cur / tgt) * 100));
            const isPct = c.metric.includes('pct');
            const isBdt = ['sales', 'emp_sales', 'growth_val'].includes(c.metric);
            const curStr = isPct ? cur.toFixed(1) + '%' : isBdt ? fmtCompact(cur) : String(Math.round(cur));
            const tgtStr = isPct ? c.target + '%' : isBdt ? fmtCompact(c.target) : String(c.target);
            const ok = cur >= Number(c.target || 0);
            return `
              <div class="rule-meter">
                <div class="rule-meter-top">
                  <span>${esc(c.label)}</span>
                  <span class="${ok ? 'chip chip-green' : 'chip chip-amber'}">${curStr} / ${tgtStr}</span>
                </div>
                <div class="progress-track"><div class="progress-fill ${ok ? 'emerald' : ''}" style="width:${pct}%"></div></div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    ` : '';

    // Doctors (Market Mapping) & Radisoft Calls summary
    const docTotal = t ? (t.doc_total || 0) : 0;
    const docEx = t ? (t.doc_exium || 0) : 0;
    const docCore = t ? (t.doc_core || 0) : 0;
    const docSup = t ? (t.doc_support || 0) : 0;
    const docPro = t ? (t.doc_prospect || 0) : 0;
    const corePct = docEx > 0 ? (docCore / docEx) * 100 : 0;
    const supPct = docEx > 0 ? (docSup / docEx) * 100 : 0;
    const proPct = docEx > 0 ? Math.max(0, 100 - corePct - supPct) : 0;
    const covPct = rec.cov_pct || (docEx > 0 ? ((rec.cu || 0) / docEx) * 100 : 0);

    // SKU split
    const skuMeta = (State.boot.meta && State.boot.meta.skus) || [];
    const empPct = rec.s > 0 ? Math.min(100, (rec.es / rec.s) * 100) : 0;
    const exmPct = Math.max(0, 100 - empPct);
    const maxSku = Math.max(1, ...(rec.skus || [1]));
    const skuRows = skuMeta.map((sk, idx) => {
      const val = Number((rec.skus && rec.skus[idx]) || 0);
      const pct = Math.min(100, (val / maxSku) * 100);
      return `
        <div class="sku-row">
          <span>${esc(sk.short)} <small style="color:var(--ink-muted)">(${sk.brand})</small></span>
          <div class="progress-track"><div class="progress-fill ${sk.brand === 'EMP' ? '' : 'teal'}" style="width:${pct}%"></div></div>
          <span style="text-align:right;">${fmtCompact(val)}</span>
        </div>
      `;
    }).join('');

    if (!State.celebratedOnce && canCelebrate) {
      State.celebratedOnce = true;
      setTimeout(() => openCelebrateModal(rec, rules, awardEval), 350);
    }

    return `
      <!-- Competitive Pace Track + Run-Rate Speedometer -->
      <section class="pace-track-panel">
        <div class="pace-lane-box">
          <div class="pace-lane-head">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <strong style="font-size:0.96rem;">Prorata Finish Track</strong>
              <span id="paceDiffChip" class="chip ${runnerAhead ? 'chip-green' : 'chip-amber'}">${runnerAhead ? `+${(simProrataAch - 100).toFixed(1)}% Ahead of Pace` : `${(100 - simProrataAch).toFixed(1)}% to Prorata 100%`}</span>
            </div>
            <span class="chip chip-blue">National ${rankStr} • Full Month ${simFullAch.toFixed(1)}%</span>
          </div>

          <div class="pace-lane-wrap">
            <div class="pace-lane-rail">
              <div id="paceLaneFill" class="pace-lane-fill" style="width:${trackFillPct}%"></div>
              <div class="pace-target-flag" style="left:${flagLeftPct}%">
                <span>100% Pace</span>
                <div class="pace-target-stem"></div>
              </div>
              <div id="paceRunnerMarker" class="pace-runner-marker ${runnerAhead ? 'ahead' : ''}" style="left:${trackFillPct}%">
                ${renderAvatar(t ? t.mio_sap : '', t && t.has_pic, (t && t.mio_name) || sess.name, 'avatar-sm')}
              </div>
            </div>
            <div class="pace-ticks">
              <span class="pace-tick" style="left:0%">0%</span>
              <span class="pace-tick" style="left:33.3%">50%</span>
              <span class="pace-tick" style="left:66.7%;color:#4f46e5;font-weight:800;">100%</span>
              <span class="pace-tick" style="left:100%">150%+</span>
            </div>
          </div>
        </div>

        <div class="speed-dial-box">
          <svg viewBox="0 0 160 95" class="speed-dial-svg">
            <path d="M 16 82 A 64 64 0 0 1 144 82" fill="none" stroke="#e2e8f0" stroke-width="14" stroke-linecap="round" />
            <path d="M 16 82 A 64 64 0 0 1 80 18" fill="none" stroke="#f59e0b" stroke-width="14" stroke-linecap="round" opacity="0.35" />
            <path d="M 80 18 A 64 64 0 0 1 144 82" fill="none" stroke="#059669" stroke-width="14" stroke-linecap="round" opacity="0.4" />
            <g id="dialNeedleGroup" transform="rotate(${dialAngle.toFixed(1)} 80 82)">
              <line x1="80" y1="82" x2="80" y2="26" stroke="#0f172a" stroke-width="3.5" stroke-linecap="round" />
              <circle cx="80" cy="82" r="6" fill="#2563eb" />
            </g>
          </svg>
          <div id="dialPaceVal" class="speed-dial-val">${paceRatio.toFixed(2)}x Velocity</div>
          <div class="speed-dial-lbl">Avg ${fmtCompact(actualDailyAvg)}/d vs Req ${fmtCompact(todayBase)}/d</div>
        </div>
      </section>

      <section class="mio-hero-grid">
        <div class="profile-banner">
          <div class="profile-top">
            ${renderAvatar(t ? t.mio_sap : '', t && t.has_pic, (t && t.mio_name) || sess.name, 'avatar-lg')}
            <div>
              <h2 class="profile-name">${esc((t && t.mio_name) || sess.name)}</h2>
              <div class="profile-loc">${esc(t ? `${t.name} (${t.code})` : sess.title)}</div>
              <div class="profile-loc">${esc(reg ? reg.name : '')}${div ? ' • ' + esc(div.name) : ''}</div>
              <div class="meta-pills" style="margin-top:6px;">
                <span class="chip chip-blue">National ${rankStr}</span>
                ${rec.streak > 0 ? `<span class="chip chip-amber">${rec.streak}d Streak</span>` : ''}
                ${canCelebrate ? `<button id="openCelebrateBtn" class="btn btn-emerald btn-sm" type="button">Congratulations Card</button>` : ''}
              </div>
            </div>
          </div>

          <div class="ring-wrap">
            <div class="svg-ring-box">
              <svg viewBox="0 0 112 112">
                <circle cx="56" cy="56" r="${ringRadius}" fill="none" stroke="#e2e8f0" stroke-width="11"></circle>
                <circle id="mioRingArc" cx="56" cy="56" r="${ringRadius}" fill="none" stroke="${ringColor}" stroke-width="11" stroke-linecap="round"
                        stroke-dasharray="${ringCirc.toFixed(1)}" stroke-dashoffset="${ringOffset.toFixed(1)}"></circle>
              </svg>
              <div class="ring-center">
                <span id="mioRingPct" class="ring-pct">${simProrataAch.toFixed(1)}%</span>
                <span id="mioRingLbl" class="ring-lbl">${State.simToday > 0 ? 'Sim Prorata' : 'Prorata Ach'}</span>
              </div>
            </div>
            <div class="ring-stats">
              <div class="stat-mini"><span>Prorata Budget</span><strong>${fmtBDT(activeBud)}</strong></div>
              <div class="stat-mini"><span id="simSalesLbl">Sales${State.simToday > 0 ? ' + Sim' : ''}</span><strong id="simSalesVal">${fmtBDT(simSales)}</strong></div>
              <div class="stat-mini"><span>Prorata Variance</span><strong id="simGapVal" style="color:${simProrataBal <= 0 ? 'var(--emerald)' : 'var(--rose)'}">${simProrataBal <= 0 ? '+' + fmtBDT(-simProrataBal) : '-' + fmtBDT(simProrataBal)}</strong></div>
              <div class="stat-mini"><span>Full Month Budget</span><strong>${fmtBDT(rec.b)} (${simFullAch.toFixed(1)}%)</strong></div>
              <div class="stat-mini"><span>Growth vs Prev</span><strong style="color:${rec.gr_val >= 0 ? 'var(--emerald)' : 'var(--rose)'}">${rec.gr_val >= 0 ? '+' : ''}${fmtCompact(rec.gr_val)} (${rec.gr_pct}%)</strong></div>
            </div>
          </div>
        </div>

        <div class="daily-mission-card">
          <div class="target-duo">
            <div class="target-box today-box">
              <span class="target-box-label">Today's Requirement</span>
              <span class="target-box-val">${fmtBDT(todayBase)} BDT</span>
              <span class="target-box-sub">${cal.remaining_working_days} Working Days Left • Initial/Day: ${fmtBDT(baseDay)}</span>
            </div>
            <div class="target-box next-box">
              <span id="simNextBoxLbl" class="target-box-label">${State.simToday > 0 ? 'Tomorrow Projected Req' : 'Cleared & Streak'}</span>
              <span id="simNextBoxVal" class="target-box-val">${State.simToday > 0 ? fmtBDT(simNextDay) + ' BDT' : `${rec.clr_days} / ${cal.elapsed_working_days} Days`}</span>
              <span id="simNextBoxSub" class="target-box-sub">${State.simToday > 0
                ? (simNextDay <= baseDay ? `Initial baseline floor maintained (${fmtBDT(baseDay)})` : `Drops by ${fmtBDT(todayBase - simNextDay)} / day`)
                : `Best Streak: ${rec.best_streak} Days`}</span>
            </div>
          </div>

          <div class="sim-box">
            <div class="sim-head">
              <strong id="simHeadVal" style="font-size:0.86rem;">Today Billing Simulator: ${fmtBDT(State.simToday)} BDT</strong>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn btn-soft btn-sm sim-preset" data-val="0">Reset</button>
                <button type="button" class="btn btn-soft btn-sm sim-preset" data-val="${Math.round(todayBase)}">1x Today</button>
                <button type="button" class="btn btn-soft btn-sm sim-preset" data-val="${Math.round(todayBase * 1.5)}">1.5x Today</button>
              </div>
            </div>
            <input id="simSlider" class="sim-slider" type="range" min="0" max="${simMax}" step="500" value="${State.simToday}" />
            <div class="sim-compare-bars">
              <div class="sim-bar-item">
                <div class="sim-bar-top"><span>Before Today Req</span><span>${fmtBDT(todayBase)}</span></div>
                <div class="progress-track"><div class="progress-fill" style="width:${todayBase > 0 ? 100 : 0}%"></div></div>
              </div>
              <div class="sim-bar-item">
                <div class="sim-bar-top"><span>Tomorrow Projected Req</span><span id="simBarVal" style="color:var(--emerald)">${fmtBDT(simNextDay)}</span></div>
                <div class="progress-track"><div id="simBarFill" class="progress-fill emerald" style="width:${todayBase > 0 ? Math.min(100, (simNextDay / todayBase) * 100) : 0}%"></div></div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Sales Line & Daily Bar Graphs -->
      <section class="split-grid">
        <div class="card">
          <div class="card-head">
            <h2 class="card-title">Cumulative Trajectory (Line)</h2>
            <div class="chart-legend">
              <span><i class="legend-dot" style="background:#2563eb;"></i>Actual</span>
              <span><i class="legend-dot" style="background:#6366f1;"></i>Target Pace</span>
            </div>
          </div>
          <div class="chart-box">${renderTrajectoryLineSvg(cal, rec.daily || [], rec.b, latestPosted)}</div>
        </div>
        <div class="card">
          <div class="card-head">
            <h2 class="card-title">Daily Sales vs Base Target (Bar)</h2>
            <div class="chart-legend">
              <span><i class="legend-dot" style="background:#059669;"></i>Cleared</span>
              <span><i class="legend-dot" style="background:#f59e0b;"></i>Below Req</span>
            </div>
          </div>
          <div class="chart-box">${renderDailyBarSvg(cal, rec.daily || [], baseDay, latestPosted, 'sales')}</div>
        </div>
      </section>

      <!-- Working Calendar -->
      <section class="card">
        <div class="card-head">
          <h2 class="card-title">Working Calendar — ${fmtMonthLabel(State.selectedMonth)}</h2>
          <div class="meta-pills">
            <span class="chip chip-green">Cleared: ${rec.clr_days}</span>
            <span class="chip chip-blue">${cal.total_working_days} Working Days</span>
            <span class="chip chip-gray">Fridays & Holidays Off</span>
          </div>
        </div>
        <div class="day-grid">${dayTiles}</div>
        ${selectedDayInfo}
      </section>

      <!-- Market Mapping Doctors & Live Radisoft Calls -->
      <section class="split-grid">
        <div class="card">
          <div class="card-head">
            <h2 class="card-title">Doctors & Call Coverage</h2>
            <span class="chip chip-teal">Cov ${covPct.toFixed(1)}%</span>
          </div>
          <div class="doc-stat-grid">
            <div class="doc-mini-box"><div class="doc-mini-val">${docTotal}</div><div class="doc-mini-lbl">Mapped Doctors</div></div>
            <div class="doc-mini-box"><div class="doc-mini-val" style="color:var(--primary)">${docEx}</div><div class="doc-mini-lbl">Exium Doctors</div></div>
            <div class="doc-mini-box"><div class="doc-mini-val" style="color:var(--teal)">${rec.ce || 0}</div><div class="doc-mini-lbl">Exium Calls</div></div>
            <div class="doc-mini-box"><div class="doc-mini-val" style="color:var(--emerald)">${rec.cu || 0}</div><div class="doc-mini-lbl">Doctors Visited</div></div>
          </div>
          <div style="font-size:0.78rem;font-weight:700;color:var(--ink-muted);margin-bottom:6px;">Market Mapping: Core ${docCore} • Support ${docSup} • Prospect ${docPro}</div>
          <div class="sku-stack" style="margin-bottom:10px;">
            <div style="width:${corePct}%;background:#2563eb;"></div>
            <div style="width:${supPct}%;background:#0d9488;"></div>
            <div style="width:${proPct}%;background:#f59e0b;"></div>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:0.78rem;font-weight:700;">
            <span>Total Calls: ${rec.ct || 0}</span>
            <span>P1 (1st Pos) Calls: ${rec.cp1 || 0}</span>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <h2 class="card-title">Daily Call Activity (Bar)</h2>
            <span class="chip chip-blue">${rec.ct || 0} MTD Calls</span>
          </div>
          <div class="chart-box">${renderDailyBarSvg(cal, rec.daily_calls || [], 0, latestPosted, 'calls')}</div>
        </div>
      </section>

      ${awardCardHtml}

      <section class="card">
        <div class="card-head">
          <h2 class="card-title">Exium SKU Mix (EMP vs EXM)</h2>
          <div class="meta-pills">
            <span class="chip chip-blue">MUPS (EMP): ${fmtBDT(rec.es)} (${empPct.toFixed(1)}%)</span>
            <span class="chip chip-teal">Legacy (EXM): ${fmtBDT(rec.xs)} (${exmPct.toFixed(1)}%)</span>
          </div>
        </div>
        <div class="sku-stack">
          <div style="width:${empPct}%;background:linear-gradient(90deg,#2563eb,#4f46e5);"></div>
          <div style="width:${exmPct}%;background:linear-gradient(90deg,#0d9488,#14b8a6);"></div>
        </div>
        <div class="sku-row-list">${skuRows}</div>
      </section>
    `;
  }

  function updateSimDomInPlace(rec, cal) {
    const activeBud = rec.pb > 0 ? rec.pb : rec.b;
    const baseDay = rec.base_day || (cal.total_working_days > 0 ? rec.b / cal.total_working_days : 0);
    const todayBase = rec.b > 0 ? Math.max(baseDay, rec.next_day || baseDay) : 0;
    const simSales = rec.s + State.simToday;
    const simProrataAch = activeBud > 0 ? (simSales / activeBud) * 100 : 0;
    const simProrataBal = activeBud - simSales;
    const simRemFullGap = Math.max(0, rec.b - simSales);
    const futureAfterToday = Math.max(cal.remaining_working_days - 1, 0);
    const rawSimNext = futureAfterToday > 0 ? (simRemFullGap / futureAfterToday) : simRemFullGap;
    const simNextDay = rec.b > 0 ? Math.max(baseDay, rawSimNext) : 0;

    const ringRadius = 46;
    const ringCirc = 2 * Math.PI * ringRadius;
    const ringOffset = ringCirc * (1 - Math.min(100, simProrataAch) / 100);
    const ringColor = simProrataAch >= 100 ? '#059669' : simProrataAch >= 70 ? '#2563eb' : '#f59e0b';

    if ($('mioRingArc')) {
      $('mioRingArc').setAttribute('stroke-dashoffset', ringOffset.toFixed(1));
      $('mioRingArc').setAttribute('stroke', ringColor);
    }
    if ($('mioRingPct')) $('mioRingPct').textContent = `${simProrataAch.toFixed(1)}%`;
    if ($('mioRingLbl')) $('mioRingLbl').textContent = State.simToday > 0 ? 'Sim Prorata' : 'Prorata Ach';
    if ($('simSalesLbl')) $('simSalesLbl').textContent = `Sales${State.simToday > 0 ? ' + Sim' : ''}`;
    if ($('simSalesVal')) $('simSalesVal').textContent = fmtBDT(simSales);
    if ($('simGapVal')) {
      $('simGapVal').textContent = simProrataBal <= 0 ? '+' + fmtBDT(-simProrataBal) : '-' + fmtBDT(simProrataBal);
      $('simGapVal').style.color = simProrataBal <= 0 ? 'var(--emerald)' : 'var(--rose)';
    }
    if ($('simHeadVal')) $('simHeadVal').textContent = `Today Billing Simulator: ${fmtBDT(State.simToday)} BDT`;
    if ($('simBarVal')) $('simBarVal').textContent = fmtBDT(simNextDay);
    if ($('simBarFill')) $('simBarFill').style.width = `${todayBase > 0 ? Math.min(100, (simNextDay / todayBase) * 100) : 0}%`;

    const trackFillPct = Math.min(100, Math.max(2, (simProrataAch / 150) * 100));
    if ($('paceLaneFill')) $('paceLaneFill').style.width = `${trackFillPct}%`;
    if ($('paceRunnerMarker')) {
      $('paceRunnerMarker').style.left = `${trackFillPct}%`;
      $('paceRunnerMarker').classList.toggle('ahead', simProrataAch >= 100);
    }
    if ($('paceDiffChip')) {
      $('paceDiffChip').textContent = simProrataAch >= 100
        ? `+${(simProrataAch - 100).toFixed(1)}% Ahead of Pace`
        : `${(100 - simProrataAch).toFixed(1)}% to Prorata 100%`;
      $('paceDiffChip').className = `chip ${simProrataAch >= 100 ? 'chip-green' : 'chip-amber'}`;
    }

    const actualDailyAvg = cal.elapsed_working_days > 0 ? (simSales / cal.elapsed_working_days) : 0;
    const paceRatio = todayBase > 0 ? Math.min(2.0, actualDailyAvg / todayBase) : 0;
    const dialAngle = -90 + (paceRatio / 2.0) * 180;
    if ($('dialNeedleGroup')) $('dialNeedleGroup').setAttribute('transform', `rotate(${dialAngle.toFixed(1)} 80 82)`);
    if ($('dialPaceVal')) $('dialPaceVal').textContent = `${paceRatio.toFixed(2)}x Velocity`;

    if ($('simNextBoxLbl')) $('simNextBoxLbl').textContent = State.simToday > 0 ? 'Tomorrow Projected Req' : 'Cleared & Streak';
    if ($('simNextBoxVal')) $('simNextBoxVal').textContent = State.simToday > 0 ? `${fmtBDT(simNextDay)} BDT` : `${rec.clr_days} / ${cal.elapsed_working_days} Days`;
    if ($('simNextBoxSub')) {
      $('simNextBoxSub').textContent = State.simToday > 0
        ? (simNextDay <= baseDay ? `Initial baseline floor maintained (${fmtBDT(baseDay)})` : `Drops by ${fmtBDT(todayBase - simNextDay)} / day`)
        : `Best Streak: ${rec.best_streak} Days`;
    }
  }

  function bindMioEvents() {
    const slider = $('simSlider');
    if (slider) {
      const sap = State.boot.session.target_sap;
      const cal = getActiveCalendar(State.selectedMonth);
      const mObj = (State.scoped && State.scoped.months && State.scoped.months[State.selectedMonth]) || null;
      const rec = (mObj && mObj.territories && mObj.territories[sap]) || emptyMonthRec(cal);
      slider.addEventListener('input', (e) => {
        State.simToday = Number(e.target.value || 0);
        updateSimDomInPlace(rec, cal);
      });
      slider.addEventListener('change', () => renderCurrentView());
    }
    document.querySelectorAll('.sim-preset').forEach((b) => {
      b.addEventListener('click', () => {
        State.simToday = Number(b.dataset.val || 0);
        renderCurrentView();
      });
    });
    document.querySelectorAll('.day-cell').forEach((cell) => {
      cell.addEventListener('click', () => {
        State.selectedDayIdx = Number(cell.dataset.dayIdx);
        renderCurrentView();
      });
    });
    if ($('openCelebrateBtn')) $('openCelebrateBtn').addEventListener('click', triggerMioCelebrate);
  }

  function triggerMioCelebrate() {
    const sap = State.boot.session.target_sap;
    const t = Maps.terrBySap.get(sap);
    const cal = getActiveCalendar(State.selectedMonth);
    const mObj = (State.scoped && State.scoped.months && State.scoped.months[State.selectedMonth]) || null;
    const rec = (mObj && mObj.territories && mObj.territories[sap]) || emptyMonthRec(cal);
    const rules = (State.boot.config.award_rules && State.boot.config.award_rules[State.selectedMonth]) || {};
    const ev = global.ExiumAdapter.evalCriteria(rec, rules, t);
    openCelebrateModal(rec, rules, ev);
  }

  /* ==================== RH / ZH / DH / ADMIN NATIONAL OVERVIEW ==================== */
  function aggregateTerritories(sapList, terrMap, rules, calDaysLen) {
    let b = 0, pb = 0, s = 0, pm = 0, es = 0, xs = 0, nextDay = 0, awardCount = 0;
    let docTot = 0, docEx = 0, ct = 0, ce = 0, cp1 = 0, cu = 0;
    const skus = [0, 0, 0, 0, 0];
    const daily = new Array(calDaysLen || 31).fill(0);
    for (const sap of sapList) {
      const rec = terrMap[sap];
      const tMeta = Maps.terrBySap.get(sap);
      if (tMeta) {
        docTot += tMeta.doc_total || 0;
        docEx += tMeta.doc_exium || 0;
      }
      if (!rec) continue;
      b += rec.b || 0;
      pb += rec.pb || 0;
      s += rec.s || 0;
      pm += rec.pm || 0;
      es += rec.es || 0;
      xs += rec.xs || 0;
      nextDay += rec.next_day || 0;
      ct += rec.ct || 0;
      ce += rec.ce || 0;
      cp1 += rec.cp1 || 0;
      cu += rec.cu || 0;
      for (let i = 0; i < 5; i++) skus[i] += (rec.skus && rec.skus[i]) || 0;
      for (let d = 0; d < daily.length; d++) daily[d] += Number((rec.daily && rec.daily[d]) || 0);
      if (hasAwardConfigured(rules) && global.ExiumAdapter.evalCriteria(rec, rules, tMeta).met) awardCount++;
    }
    const ach = b > 0 ? (s / b) * 100 : 0;
    const pAch = pb > 0 ? (s / pb) * 100 : ach;
    const gap = Math.max(0, b - s);
    const empPct = s > 0 ? (es / s) * 100 : 0;
    const grVal = s - pm;
    const grPct = pm > 0 ? ((s - pm) / pm) * 100 : 0;
    const covPct = docEx > 0 ? (cu / docEx) * 100 : 0;
    return { count: sapList.length, b, pb, s, pm, es, xs, ach, pAch, gap, nextDay, empPct, grVal, grPct, awardCount, skus, docTot, docEx, ct, ce, cp1, cu, covPct, daily };
  }

  function renderLeaderDashboard(sess) {
    const h = State.boot.hierarchy;
    const mObj = (State.scoped && State.scoped.months && State.scoped.months[State.selectedMonth]) || null;
    const terrMap = (mObj && mObj.territories) || {};
    const cal = getActiveCalendar(State.selectedMonth);
    const calLen = (cal.all_days || []).length;
    const rules = (State.boot.config.award_rules && State.boot.config.award_rules[State.selectedMonth]) || {};
    const awardOn = hasAwardConfigured(rules);
    const latestPosted = (State.boot.meta && State.boot.meta.latest_posted_date) || '';

    const myTerrs = (h.territories || []).filter((t) => {
      if (sess.role === 'admin') return true;
      if (sess.role === 'dh') return t.division_sap === sess.target_sap;
      if (sess.role === 'zh') return t.zone_sap === sess.target_sap;
      if (sess.role === 'rh') return t.region_sap === sess.target_sap;
      return false;
    });

    const tot = aggregateTerritories(myTerrs.map((t) => t.sap_code), terrMap, rules, calLen);
    const activeBud = tot.pb > 0 ? tot.pb : tot.b;
    const totBaseDay = cal.total_working_days > 0 ? tot.b / cal.total_working_days : 0;

    let subGroupsHtml = '';
    let unitBarChartHtml = '';
    if (sess.role === 'admin' || sess.role === 'dh' || sess.role === 'zh') {
      const unitList = sess.role === 'admin'
        ? (h.divisions || [])
        : sess.role === 'dh'
          ? (h.zones || []).filter((z) => z.division_sap === sess.target_sap)
          : (h.regions || []).filter((r) => r.zone_sap === sess.target_sap);
      const fieldKey = sess.role === 'admin' ? 'division_sap' : sess.role === 'dh' ? 'zone_sap' : 'region_sap';
      const subRows = unitList.map((u) => {
        const saps = myTerrs.filter((t) => t[fieldKey] === u.sap_code).map((t) => t.sap_code);
        const agg = aggregateTerritories(saps, terrMap, rules, calLen);
        return { u, agg };
      }).sort((a, b) => b.agg.pAch - a.agg.pAch);

      const unitTitle = sess.role === 'admin' ? 'Division Summary' : sess.role === 'dh' ? 'Zone Summary' : 'Region Summary';
      unitBarChartHtml = `
        <section class="split-grid">
          <div class="card">
            <div class="card-head">
              <h2 class="card-title">${unitTitle} — Prorata Ach % (Bar)</h2>
              <span class="chip chip-blue">Top ${Math.min(12, subRows.length)}</span>
            </div>
            ${renderHorizontalBarSvg(subRows.map((x) => ({ label: x.u.name, val: x.agg.pAch })))}
          </div>
          <div class="card">
            <div class="card-head">
              <h2 class="card-title">Team Cumulative Trajectory (Line)</h2>
              <div class="chart-legend">
                <span><i class="legend-dot" style="background:#2563eb;"></i>Actual</span>
                <span><i class="legend-dot" style="background:#6366f1;"></i>Target Pace</span>
              </div>
            </div>
            <div class="chart-box">${renderTrajectoryLineSvg(cal, tot.daily, tot.b, latestPosted)}</div>
          </div>
        </section>
      `;

      subGroupsHtml = `
        <section class="card">
          <div class="card-head">
            <h2 class="card-title">${unitTitle}</h2>
            <span class="chip chip-blue">${subRows.length} Units</span>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr><th>Unit & Head</th><th>Prorata Bud</th><th>Sales</th><th>Prorata Ach %</th><th>MUPS %</th><th>Calls (Cov)</th><th>Today Req</th>${awardOn ? '<th>Awards</th>' : ''}</tr>
              </thead>
              <tbody>
                ${subRows.map(({ u, agg }) => `
                  <tr>
                    <td>
                      <div class="member-cell">
                        ${renderAvatar(u.head_sap, u.has_pic, u.head_name || u.name, 'avatar-md')}
                        <div>
                          <div class="member-title">${esc(u.name)}</div>
                          <div class="member-sub">${esc(u.head_name || '')}</div>
                        </div>
                      </div>
                    </td>
                    <td>${fmtBDT(agg.pb > 0 ? agg.pb : agg.b)}</td>
                    <td><strong>${fmtBDT(agg.s)}</strong></td>
                    <td><strong>${agg.pAch.toFixed(1)}%</strong><div class="progress-track" style="width:84px;margin-top:4px;"><div class="progress-fill ${agg.pAch >= 100 ? 'emerald' : ''}" style="width:${Math.min(100, agg.pAch)}%"></div></div></td>
                    <td><span class="chip chip-teal">${agg.empPct.toFixed(1)}%</span></td>
                    <td><strong>${agg.ce}</strong> <small style="color:var(--ink-muted)">(${agg.covPct.toFixed(0)}%)</small></td>
                    <td>${fmtBDT(agg.nextDay)}</td>
                    ${awardOn ? `<td><span class="chip chip-violet">${agg.awardCount}/${agg.count}</span></td>` : ''}
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </section>
      `;
    } else {
      unitBarChartHtml = `
        <section class="split-grid">
          <div class="card">
            <div class="card-head"><h2 class="card-title">Region Trajectory (Line)</h2></div>
            <div class="chart-box">${renderTrajectoryLineSvg(cal, tot.daily, tot.b, latestPosted)}</div>
          </div>
          <div class="card">
            <div class="card-head"><h2 class="card-title">Daily Region Sales (Bar)</h2></div>
            <div class="chart-box">${renderDailyBarSvg(cal, tot.daily, totBaseDay, latestPosted, 'sales')}</div>
          </div>
        </section>
      `;
    }

    const skuMeta = (State.boot.meta && State.boot.meta.skus) || [];
    const maxSku = Math.max(1, ...tot.skus);

    const q = State.teamSearch.trim().toLowerCase();
    const filteredTerrs = myTerrs.filter((t) => {
      if (State.teamFilterSub) {
        if (sess.role === 'admin' && t.division_sap !== State.teamFilterSub) return false;
        if (sess.role === 'dh' && t.zone_sap !== State.teamFilterSub) return false;
        if (sess.role === 'zh' && t.region_sap !== State.teamFilterSub) return false;
      }
      if (!q) return true;
      return `${t.sap_code} ${t.code} ${t.name} ${t.mio_name}`.toLowerCase().includes(q);
    }).map((t) => ({ t, rec: terrMap[t.sap_code] || emptyMonthRec(cal) }))
      .sort((a, b) => (b.rec.p_ach || b.rec.ach) - (a.rec.p_ach || a.rec.ach));

    const subOpts = sess.role === 'admin'
      ? [`<option value="">All Divisions</option>`].concat((h.divisions || []).map((d) => `<option value="${d.sap_code}" ${State.teamFilterSub === d.sap_code ? 'selected' : ''}>${esc(d.name)}</option>`))
      : sess.role === 'dh'
        ? [`<option value="">All Zones</option>`].concat((h.zones || []).filter((z) => z.division_sap === sess.target_sap).map((z) => `<option value="${z.sap_code}" ${State.teamFilterSub === z.sap_code ? 'selected' : ''}>${esc(z.name)}</option>`))
        : sess.role === 'zh'
          ? [`<option value="">All Regions</option>`].concat((h.regions || []).filter((r) => r.zone_sap === sess.target_sap).map((r) => `<option value="${r.sap_code}" ${State.teamFilterSub === r.sap_code ? 'selected' : ''}>${esc(r.name)}</option>`))
          : [];

    const scopeHead = sess.role === 'admin' ? 'National Overview' : sess.title;

    return `
      <section class="card" style="background:linear-gradient(135deg,#ffffff 0%,#eff6ff 100%);">
        <div class="card-head" style="margin-bottom:8px;">
          <div style="display:flex;align-items:center;gap:12px;">
            ${sess.role !== 'admin' ? renderAvatar(sess.sap_pic, sess.has_pic, sess.name, 'avatar-lg') : ''}
            <div>
              <h2 class="card-title" style="font-size:1.15rem;">${esc(scopeHead)}</h2>
              <div class="member-sub">${esc(sess.name)} • ${fmtMonthLabel(State.selectedMonth)} • ${tot.count} Territories</div>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${sess.role === 'admin' ? `<button id="leaderSyncBtn" class="btn btn-soft btn-sm" type="button">Sync ERP Now</button>` : ''}
            <button id="exportTeamExcelBtn" class="btn btn-emerald btn-sm" type="button">Export Excel</button>
          </div>
        </div>
        <div class="pulse-grid">
          <div class="kpi-card">
            <span class="kpi-label">Sales / Prorata Bud</span>
            <span class="kpi-val">${fmtCompact(tot.s)} <small style="font-size:0.78rem;color:var(--ink-muted)">/ ${fmtCompact(activeBud)}</small></span>
            <span class="kpi-sub">Full Bud: ${fmtCompact(tot.b)} (${tot.ach.toFixed(1)}%)</span>
          </div>
          <div class="kpi-card accent-emerald">
            <span class="kpi-label">Prorata Ach %</span>
            <span class="kpi-val">${tot.pAch.toFixed(1)}%</span>
            <span class="kpi-sub">Today Req: ${fmtCompact(tot.nextDay)}</span>
          </div>
          <div class="kpi-card accent-amber">
            <span class="kpi-label">MUPS Share & Growth</span>
            <span class="kpi-val">${tot.empPct.toFixed(1)}% <small style="font-size:0.78rem;color:var(--ink-muted)">MUPS</small></span>
            <span class="kpi-sub">Growth: ${tot.grVal >= 0 ? '+' : ''}${fmtCompact(tot.grVal)} (${tot.grPct.toFixed(1)}%)</span>
          </div>
          <div class="kpi-card accent-violet">
            <span class="kpi-label">Doctors & Calls</span>
            <span class="kpi-val">${tot.ce.toLocaleString()} <small style="font-size:0.78rem;color:var(--ink-muted)">Calls</small></span>
            <span class="kpi-sub">${tot.docEx.toLocaleString()} Exium Drs • ${tot.covPct.toFixed(1)}% Cov</span>
          </div>
        </div>
      </section>

      ${unitBarChartHtml}
      ${subGroupsHtml}

      <section class="card">
        <div class="card-head">
          <h2 class="card-title">SKU Performance</h2>
          <span class="chip chip-blue">MUPS ${tot.empPct.toFixed(1)}%</span>
        </div>
        <div class="sku-row-list">
          ${skuMeta.map((sk, idx) => `
            <div class="sku-row">
              <span>${esc(sk.short)} <small style="color:var(--ink-muted)">(${sk.brand})</small></span>
              <div class="progress-track"><div class="progress-fill ${sk.brand === 'EMP' ? '' : 'teal'}" style="width:${Math.min(100, (tot.skus[idx] / maxSku) * 100)}%"></div></div>
              <span style="text-align:right;">${fmtCompact(tot.skus[idx])}</span>
            </div>
          `).join('')}
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h2 class="card-title">Territories</h2>
          <span class="chip chip-gray">${filteredTerrs.length}</span>
        </div>
        <div class="filter-bar">
          ${subOpts.length ? `<select id="teamSubSel" class="ctrl-select">${subOpts.join('')}</select>` : ''}
          <input id="teamSearchInput" class="ctrl-input" style="max-width:260px;" type="text" placeholder="Search SAP / Territory / MIO..." value="${esc(State.teamSearch)}" />
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>MIO & Territory</th><th>Prorata Bud</th><th>Sales</th><th>Prorata %</th><th>Today Req</th><th>MUPS %</th><th>Doctors / Calls</th><th>Cleared / Streak</th>${awardOn ? '<th>Award</th>' : ''}</tr>
            </thead>
            <tbody>
              ${filteredTerrs.slice(0, 150).map(({ t, rec }) => {
                const pa = rec.p_ach != null ? rec.p_ach : rec.ach;
                const ev = awardOn ? global.ExiumAdapter.evalCriteria(rec, rules, t) : null;
                return `
                  <tr>
                    <td>
                      <div class="member-cell">
                        ${renderAvatar(t.mio_sap, t.has_pic, t.mio_name || t.name, 'avatar-md')}
                        <div>
                          <div class="member-title">${esc(t.mio_name || t.name)}</div>
                          <div class="member-sub">${esc(t.name)} (${esc(t.code)})</div>
                        </div>
                      </div>
                    </td>
                    <td>${fmtBDT(rec.pb > 0 ? rec.pb : rec.b)}</td>
                    <td><strong>${fmtBDT(rec.s)}</strong></td>
                    <td><strong>${pa.toFixed(1)}%</strong><div class="progress-track" style="width:76px;margin-top:4px;"><div class="progress-fill ${pa >= 100 ? 'emerald' : ''}" style="width:${Math.min(100, pa)}%"></div></div></td>
                    <td>${fmtBDT(rec.next_day)}</td>
                    <td><span class="chip chip-teal">${rec.emp_pct.toFixed(1)}%</span></td>
                    <td><strong>${rec.ce || 0}</strong> / ${t.doc_exium || 0} <small style="color:var(--ink-muted)">(${(rec.cov_pct || 0).toFixed(0)}%)</small></td>
                    <td>${rec.clr_days}d ${rec.streak > 0 ? `<span class="chip chip-amber">${rec.streak}d</span>` : ''}</td>
                    ${awardOn ? `<td>${ev.met ? `<span class="chip chip-green">${esc(rules.reward_label || 'Met')}</span>` : `<span class="chip chip-gray">${ev.hits}/${ev.total}</span>`}</td>` : ''}
                  </tr>
                `;
              }).join('') || `<tr><td colspan="${awardOn ? 9 : 8}" style="text-align:center;padding:24px;">No territories</td></tr>`}
            </tbody>
          </table>
        </div>
      </section>
    `;
  }

  function bindLeaderEvents(sess) {
    if ($('teamSubSel')) $('teamSubSel').addEventListener('change', (e) => { State.teamFilterSub = e.target.value; renderCurrentView(); });
    if ($('teamSearchInput')) $('teamSearchInput').addEventListener('input', (e) => {
      State.teamSearch = e.target.value; renderCurrentView();
      const el = $('teamSearchInput'); el.focus(); el.setSelectionRange(el.value.length, el.value.length);
    });
    if ($('exportTeamExcelBtn')) $('exportTeamExcelBtn').addEventListener('click', () => exportScopedExcel(sess));
    if ($('leaderSyncBtn')) $('leaderSyncBtn').addEventListener('click', async () => {
      showToast('Sync queued...');
      await global.ExiumAdapter.triggerSyncNow();
      await loadAndRender();
    });
  }

  function exportScopedExcel(sess) {
    if (!global.XLSX) { showToast('Excel utility unavailable'); return; }
    const h = State.boot.hierarchy;
    const mObj = (State.scoped && State.scoped.months && State.scoped.months[State.selectedMonth]) || null;
    const terrMap = (mObj && mObj.territories) || {};
    const rules = (State.boot.config.award_rules && State.boot.config.award_rules[State.selectedMonth]) || {};
    const awardOn = hasAwardConfigured(rules);
    const rows = [['SAPAreaCode', 'AreaCode', 'Territory', 'Region', 'Zone', 'Division', 'MIO SAP', 'MIO Name', 'Full Budget', 'Prorata Budget', 'Sales', 'Prorata Ach %', 'Full Ach %', 'Today Req', 'MUPS Sales', 'MUPS %', 'Mapped Doctors', 'Exium Doctors', 'Total Calls', 'Exium Calls', 'Doctors Visited', 'Coverage %', 'Cleared Days', 'Streak', 'Award']];
    (h.territories || []).forEach((t) => {
      const rec = terrMap[t.sap_code];
      if (!rec) return;
      const reg = Maps.regBySap.get(t.region_sap);
      const zone = Maps.zoneBySap.get(t.zone_sap);
      const div = Maps.divBySap.get(t.division_sap);
      const ev = awardOn ? global.ExiumAdapter.evalCriteria(rec, rules, t) : { met: false, hits: 0, total: 0 };
      rows.push([
        t.sap_code, t.code, t.name, reg ? reg.name : '', zone ? zone.name : '', div ? div.name : '',
        t.mio_sap, t.mio_name, rec.b, rec.pb, rec.s, rec.p_ach != null ? rec.p_ach : rec.ach, rec.ach, rec.next_day,
        rec.es, rec.emp_pct, t.doc_total || 0, t.doc_exium || 0, rec.ct || 0, rec.ce || 0, rec.cu || 0, rec.cov_pct || 0,
        rec.clr_days, rec.streak, awardOn ? (ev.met ? (rules.reward_label || 'Qualified') : `${ev.hits}/${ev.total}`) : 'Not Set'
      ]);
    });
    const wb = global.XLSX.utils.book_new();
    const ws = global.XLSX.utils.aoa_to_sheet(rows);
    global.XLSX.utils.book_append_sheet(wb, ws, State.selectedMonth);
    global.XLSX.writeFile(wb, `Exium_MUPS_${sess.role}_${State.selectedMonth}.xlsx`);
    showToast('Exported Excel');
  }

  /* ==================== ADMIN CONTROL CENTER ==================== */
  function renderAdminControls() {
    const cfg = State.boot.config || {};
    const allMonths = ['2026-12', ...MONTHS_2027];
    if (!allMonths.includes(State.adminAwardMonth)) State.adminAwardMonth = allMonths[0];
    if (!allMonths.includes(State.adminCalMonth)) State.adminCalMonth = allMonths[0];

    const ruleObj = (cfg.award_rules && cfg.award_rules[State.adminAwardMonth]) || {
      award_title: `${fmtMonthLabel(State.adminAwardMonth)} MIO Award`,
      reward_label: '',
      match_mode: 'ALL',
      criteria: []
    };

    const congratsCfg = cfg.congrats_rules || {
      enabled: true,
      match_mode: 'ALL',
      unlock_on_award: false,
      criteria: [{ id: 'cg1', label: 'Full Month Budget Ach %', metric: 'ach_pct', op: '>=', target: 100 }]
    };

    const budgets2027 = (State.scoped && State.scoped.budgets_2027) || cfg.budgets_2027 || {};
    const loaded2027Counts = MONTHS_2027.map((ym) => {
      const cnt = budgets2027[ym] ? Object.keys(budgets2027[ym]).length : 0;
      return `<span class="chip ${cnt > 0 ? 'chip-green' : 'chip-gray'}">${ym.slice(5)}: ${cnt}</span>`;
    }).join('');

    const criteriaRowsHtml = (ruleObj.criteria || []).map((c, idx) => `
      <div class="criteria-builder-row" data-idx="${idx}">
        <input type="text" class="ctrl-input crit-label" value="${esc(c.label)}" placeholder="Criteria Label" />
        <select class="ctrl-select crit-metric">
          ${AWARD_METRICS.map((m) => `<option value="${m.id}" ${c.metric === m.id ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
        </select>
        <select class="ctrl-select crit-op">
          ${['>=', '>', '<=', '=='].map((op) => `<option value="${op}" ${(c.op || '>=') === op ? 'selected' : ''}>${op}</option>`).join('')}
        </select>
        <input type="number" step="any" class="ctrl-input crit-target" value="${c.target}" />
        <button type="button" class="btn btn-danger btn-sm crit-del-btn" data-idx="${idx}">Remove</button>
      </div>
    `).join('');

    const congratsRowsHtml = (congratsCfg.criteria || []).map((c, idx) => `
      <div class="criteria-builder-row" data-idx="${idx}">
        <input type="text" class="ctrl-input cg-label" value="${esc(c.label)}" placeholder="Label" />
        <select class="ctrl-select cg-metric">
          ${AWARD_METRICS.map((m) => `<option value="${m.id}" ${c.metric === m.id ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
        </select>
        <select class="ctrl-select cg-op">
          ${['>=', '>', '<=', '=='].map((op) => `<option value="${op}" ${(c.op || '>=') === op ? 'selected' : ''}>${op}</option>`).join('')}
        </select>
        <input type="number" step="any" class="ctrl-input cg-target" value="${c.target}" />
        <button type="button" class="btn btn-danger btn-sm cg-del-btn" data-idx="${idx}">Remove</button>
      </div>
    `).join('');

    // Interactive Calendar Grid for Admin
    const admCal = getActiveCalendar(State.adminCalMonth);
    const admCalHtml = (admCal.all_days || []).map((dm) => {
      const cls = dm.is_friday ? 'adm-cal-day is-friday' : dm.is_holiday ? 'adm-cal-day is-holiday' : 'adm-cal-day';
      return `
        <button type="button" class="${cls}" ${dm.is_friday ? 'disabled' : ''} data-date="${dm.date}" title="${dm.date} (${dm.weekday || ''})">
          <span>${dm.day}</span>
          <span style="font-size:0.65rem;">${dm.is_friday ? 'Fri' : dm.is_holiday ? 'Off' : 'Work'}</span>
        </button>
      `;
    }).join('');

    return `
      <section class="admin-grid">
        <div class="card">
          <div class="card-head"><h2 class="card-title">App Title & Identity</h2></div>
          <div class="field-group">
            <label class="field-label" for="admAppTitle">Application Name</label>
            <div class="pin-flex">
              <input id="admAppTitle" class="ctrl-input" type="text" value="${esc(cfg.app_title || 'Exium MUPS Budget and Sales')}" />
              <button id="saveAppTitleBtn" class="btn btn-primary" type="button">Save</button>
            </div>
          </div>

          <hr style="border:0;border-top:1px solid var(--border);margin:16px 0;" />

          <div class="card-head" style="margin-bottom:8px;">
            <h2 class="card-title">Adjustable Working Calendar (${admCal.total_working_days} Working Days)</h2>
            <select id="admCalMonthSel" class="ctrl-select" style="height:32px;">
              ${allMonths.map((ym) => `<option value="${ym}" ${State.adminCalMonth === ym ? 'selected' : ''}>${fmtMonthLabel(ym)}</option>`).join('')}
            </select>
          </div>
          <div class="adm-cal-grid">${admCalHtml}</div>

          <hr style="border:0;border-top:1px solid var(--border);margin:16px 0;" />

          <div class="card-head" style="margin-bottom:8px;"><h2 class="card-title">Cloud Config URL (Google Apps Script)</h2></div>
          <div class="pin-flex">
            <input id="admCloudUrl" class="ctrl-input" type="url" placeholder="https://script.google.com/macros/s/.../exec" value="${esc(global.ExiumAdapter.getCloudUrl())}" />
            <button id="saveCloudUrlBtn" class="btn btn-soft" type="button">Save</button>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h2 class="card-title">2027 Month-Wise Budget Manager</h2></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
            <button id="dl2027Btn" class="btn btn-soft" type="button">Download 2027 Excel Template</button>
            <label class="btn btn-emerald" style="margin:0;">
              Import 2027 Excel (.xlsx)
              <input id="ul2027Input" type="file" accept=".xlsx,.xls" class="hidden" />
            </label>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px;">${loaded2027Counts}</div>
          <div class="pin-flex">
            <select id="copyTarget2027" class="ctrl-select">
              ${MONTHS_2027.map((ym) => `<option value="${ym}">Seed ${fmtMonthLabel(ym)} from Dec Baseline</option>`).join('')}
            </select>
            <button id="seed2027Btn" class="btn btn-primary" type="button">Apply</button>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h2 class="card-title">Monthly MIO Award Criteria (Admin Only)</h2>
          <select id="admAwardMonthSel" class="ctrl-select">
            ${allMonths.map((ym) => `<option value="${ym}" ${State.adminAwardMonth === ym ? 'selected' : ''}>${fmtMonthLabel(ym)}</option>`).join('')}
          </select>
        </div>

        <div class="cascade-grid" style="margin-top:0;margin-bottom:12px;">
          <div class="field-group">
            <label class="field-label" for="admAwardTitle">Award Name</label>
            <input id="admAwardTitle" class="ctrl-input" type="text" value="${esc(ruleObj.award_title || '')}" />
          </div>
          <div class="field-group">
            <label class="field-label" for="admRewardLabel">Reward / Badge Label</label>
            <input id="admRewardLabel" class="ctrl-input" type="text" value="${esc(ruleObj.reward_label || '')}" placeholder="e.g. 3,000 Award" />
          </div>
          <div class="field-group">
            <label class="field-label" for="admMatchMode">Qualification Logic</label>
            <select id="admMatchMode" class="ctrl-select">
              <option value="ALL" ${ruleObj.match_mode === 'ALL' ? 'selected' : ''}>ALL Criteria Must Meet</option>
              <option value="ANY" ${ruleObj.match_mode === 'ANY' ? 'selected' : ''}>ANY Single Criteria</option>
            </select>
          </div>
        </div>

        <div id="criteriaListWrap" style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px;">
          ${criteriaRowsHtml || '<span class="chip chip-gray">No Award set for this month</span>'}
        </div>

        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button id="addCritRowBtn" class="btn btn-soft" type="button">+ Add Criterion</button>
          <button id="saveAwardRulesBtn" class="btn btn-primary" type="button">Save Award Rules</button>
          <button id="clearAwardRulesBtn" class="btn btn-danger" type="button">Clear Award</button>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h2 class="card-title">Congratulations Card Unlock Criteria</h2>
          <label style="display:flex;align-items:center;gap:6px;font-size:0.84rem;font-weight:700;cursor:pointer;">
            <input id="admCongratsEnabled" type="checkbox" ${congratsCfg.enabled ? 'checked' : ''} />
            Enabled
          </label>
        </div>
        <div class="cascade-grid" style="margin-top:0;margin-bottom:12px;">
          <div class="field-group">
            <label class="field-label" for="admCongratsMode">Unlock Logic</label>
            <select id="admCongratsMode" class="ctrl-select">
              <option value="ALL" ${congratsCfg.match_mode === 'ALL' ? 'selected' : ''}>ALL Criteria Must Meet</option>
              <option value="ANY" ${congratsCfg.match_mode === 'ANY' ? 'selected' : ''}>ANY Single Criteria</option>
            </select>
          </div>
          <div class="field-group" style="justify-content:flex-end;">
            <label style="display:flex;align-items:center;gap:6px;font-size:0.82rem;font-weight:700;cursor:pointer;">
              <input id="admCongratsOnAward" type="checkbox" ${congratsCfg.unlock_on_award ? 'checked' : ''} />
              Also Unlock on Monthly Award Qualified
            </label>
          </div>
        </div>
        <div id="cgCriteriaListWrap" style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px;">
          ${congratsRowsHtml}
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button id="addCgRowBtn" class="btn btn-soft" type="button">+ Add Unlock Criterion</button>
          <button id="saveCongratsBtn" class="btn btn-primary" type="button">Save Congratulations Criteria</button>
        </div>
      </section>
    `;
  }

  function readAwardDraftFromDom() {
    const rows = Array.from(document.querySelectorAll('#criteriaListWrap .criteria-builder-row')).map((row, idx) => ({
      id: `c${idx + 1}`,
      label: row.querySelector('.crit-label').value.trim() || 'Criteria',
      metric: row.querySelector('.crit-metric').value,
      op: row.querySelector('.crit-op').value,
      target: Number(row.querySelector('.crit-target').value || 0)
    }));
    return {
      award_title: $('admAwardTitle').value.trim() || 'Monthly MIO Award',
      reward_label: $('admRewardLabel').value.trim() || 'Award Met',
      match_mode: $('admMatchMode').value || 'ALL',
      criteria: rows
    };
  }

  function readCongratsDraftFromDom() {
    const rows = Array.from(document.querySelectorAll('#cgCriteriaListWrap .criteria-builder-row')).map((row, idx) => ({
      id: `cg${idx + 1}`,
      label: row.querySelector('.cg-label').value.trim() || 'Criterion',
      metric: row.querySelector('.cg-metric').value,
      op: row.querySelector('.cg-op').value,
      target: Number(row.querySelector('.cg-target').value || 0)
    }));
    return {
      enabled: Boolean($('admCongratsEnabled').checked),
      match_mode: $('admCongratsMode').value || 'ALL',
      unlock_on_award: Boolean($('admCongratsOnAward').checked),
      criteria: rows
    };
  }

  function bindAdminEvents() {
    const authHash = State.boot.session._pin_hash || '';
    $('saveAppTitleBtn').addEventListener('click', async () => {
      const title = $('admAppTitle').value.trim();
      if (!title) return;
      const res = await global.ExiumAdapter.saveAdminConfig({ app_title: title }, authHash);
      if (res.ok) {
        State.boot.config = res.config;
        if (res.leaderboard) State.boot.leaderboard = res.leaderboard;
        updateHeaderBar();
        showToast('App title updated');
      }
    });

    $('admCalMonthSel').addEventListener('change', (e) => {
      State.adminCalMonth = e.target.value;
      renderCurrentView();
    });

    document.querySelectorAll('.adm-cal-day:not(.is-friday)').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const dt = btn.dataset.date;
        const cur = new Set(State.boot.config.excluded_holidays || []);
        if (cur.has(dt)) cur.delete(dt);
        else cur.add(dt);
        const list = Array.from(cur).sort();
        const res = await global.ExiumAdapter.saveAdminConfig({ excluded_holidays: list }, authHash);
        if (res.ok) {
          State.boot.config = res.config;
          State.scoped = res.scoped;
          if (res.leaderboard) State.boot.leaderboard = res.leaderboard;
          for (const ym of Object.keys(res.scoped.months || {})) State.boot.calendars[ym] = res.scoped.months[ym].calendar;
          showToast(`Updated ${dt}`);
          renderCurrentView();
        }
      });
    });

    $('saveCloudUrlBtn').addEventListener('click', () => {
      global.ExiumAdapter.setCloudUrl($('admCloudUrl').value);
      showToast('Cloud URL saved');
    });

    $('dl2027Btn').addEventListener('click', () => global.ExiumAdapter.download2027Template());

    $('ul2027Input').addEventListener('change', async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const res = await global.ExiumAdapter.upload2027Workbook(f);
      if (res.ok) {
        if (res.config) State.boot.config = res.config;
        if (res.scoped) State.scoped = res.scoped;
        if (res.leaderboard) State.boot.leaderboard = res.leaderboard;
        for (const ym of Object.keys(res.scoped.months || {})) State.boot.calendars[ym] = res.scoped.months[ym].calendar;
        populateMonthDropdown();
        showToast(`Imported ${res.updated_cells} cells across ${res.months.length} months`);
        renderCurrentView();
      } else {
        showToast(res.error || 'Import failed');
      }
    });

    $('seed2027Btn').addEventListener('click', async () => {
      const targetYm = $('copyTarget2027').value;
      const activeYm = (State.boot.meta && State.boot.meta.active_ym) || '2026-12';
      const srcTerrs = (State.scoped && State.scoped.months && State.scoped.months[activeYm] && State.scoped.months[activeYm].territories) || {};
      const budgets = { ...(State.boot.config.budgets_2027 || {}) };
      budgets[targetYm] = {};
      Object.keys(srcTerrs).forEach((sap) => { budgets[targetYm][sap] = srcTerrs[sap].b || 0; });
      const res = await global.ExiumAdapter.saveAdminConfig({ budgets_2027: budgets }, authHash);
      if (res.ok) {
        State.boot.config = res.config;
        State.scoped = res.scoped;
        if (res.leaderboard) State.boot.leaderboard = res.leaderboard;
        for (const ym of Object.keys(res.scoped.months || {})) State.boot.calendars[ym] = res.scoped.months[ym].calendar;
        populateMonthDropdown();
        showToast(`Applied budgets for ${fmtMonthLabel(targetYm)}`);
        renderCurrentView();
      }
    });

    $('admAwardMonthSel').addEventListener('change', (e) => {
      State.adminAwardMonth = e.target.value;
      renderCurrentView();
    });

    $('addCritRowBtn').addEventListener('click', () => {
      const draft = readAwardDraftFromDom();
      draft.criteria.push({ id: `c${draft.criteria.length + 1}`, label: 'Prorata Ach %', metric: 'p_ach_pct', op: '>=', target: 100 });
      State.boot.config.award_rules = { ...(State.boot.config.award_rules || {}), [State.adminAwardMonth]: draft };
      renderCurrentView();
    });

    document.querySelectorAll('.crit-del-btn').forEach((b) => {
      b.addEventListener('click', () => {
        const draft = readAwardDraftFromDom();
        draft.criteria.splice(Number(b.dataset.idx), 1);
        State.boot.config.award_rules = { ...(State.boot.config.award_rules || {}), [State.adminAwardMonth]: draft };
        renderCurrentView();
      });
    });

    $('saveAwardRulesBtn').addEventListener('click', async () => {
      const draft = readAwardDraftFromDom();
      const updated = { ...(State.boot.config.award_rules || {}), [State.adminAwardMonth]: draft };
      const res = await global.ExiumAdapter.saveAdminConfig({ award_rules: updated }, authHash);
      if (res.ok) {
        State.boot.config = res.config;
        if (res.leaderboard) State.boot.leaderboard = res.leaderboard;
        showToast(`Saved ${fmtMonthLabel(State.adminAwardMonth)} Award rules`);
        renderCurrentView();
      }
    });

    $('clearAwardRulesBtn').addEventListener('click', async () => {
      const updated = { ...(State.boot.config.award_rules || {}) };
      delete updated[State.adminAwardMonth];
      const res = await global.ExiumAdapter.saveAdminConfig({ award_rules: updated }, authHash);
      if (res.ok) {
        State.boot.config = res.config;
        if (res.leaderboard) State.boot.leaderboard = res.leaderboard;
        showToast(`Cleared Award for ${fmtMonthLabel(State.adminAwardMonth)}`);
        renderCurrentView();
      }
    });

    $('addCgRowBtn').addEventListener('click', () => {
      const draft = readCongratsDraftFromDom();
      draft.criteria.push({ id: `cg${draft.criteria.length + 1}`, label: 'Prorata Ach %', metric: 'p_ach_pct', op: '>=', target: 100 });
      State.boot.config.congrats_rules = draft;
      renderCurrentView();
    });

    document.querySelectorAll('.cg-del-btn').forEach((b) => {
      b.addEventListener('click', () => {
        const draft = readCongratsDraftFromDom();
        draft.criteria.splice(Number(b.dataset.idx), 1);
        State.boot.config.congrats_rules = draft;
        renderCurrentView();
      });
    });

    $('saveCongratsBtn').addEventListener('click', async () => {
      const draft = readCongratsDraftFromDom();
      const res = await global.ExiumAdapter.saveAdminConfig({ congrats_rules: draft }, authHash);
      if (res.ok) {
        State.boot.config = res.config;
        showToast('Saved Congratulations criteria');
        renderCurrentView();
      }
    });
  }

  /* ==================== SIGN IN MODAL ==================== */
  function openLoginModal() {
    $('loginErrorBox').classList.add('hidden');
    $('pinInput').value = '';
    setLoginRole('mio');
    $('loginModal').classList.remove('hidden');
  }

  function setLoginRole(role) {
    State.loginRole = role;
    State.selectedSap = '';
    $('quickSapInput').value = '';
    $('quickSearchList').classList.add('hidden');
    document.querySelectorAll('#loginRoleTabs .role-tab').forEach((b) => b.classList.toggle('active', b.dataset.role === role));

    const isAdmin = role === 'admin';
    $('hierarchyPickerBox').classList.toggle('hidden', isAdmin);
    $('loginRoleTabs').classList.toggle('hidden', isAdmin);
    $('adminRoleBtn').classList.toggle('hidden', isAdmin);
    $('adminBackWrap').classList.toggle('hidden', !isAdmin);

    if (isAdmin) {
      $('loginTitle').textContent = 'Admin Sign In';
      $('selectedMemberPreview').classList.add('hidden');
      $('pinHintText').textContent = 'Admin Password';
      $('pinInput').placeholder = 'Enter password';
      $('pinInput').removeAttribute('maxlength');
      $('pinInput').setAttribute('inputmode', 'text');
      $('pinInput').focus();
      return;
    }

    $('loginTitle').textContent = 'Sign In';
    $('pinInput').placeholder = 'Last 4 digits';
    $('pinInput').setAttribute('maxlength', '12');
    $('pinInput').setAttribute('inputmode', 'numeric');
    $('fgZone').classList.toggle('hidden', role === 'dh');
    $('fgReg').classList.toggle('hidden', role === 'dh' || role === 'zh');
    $('fgTerr').classList.toggle('hidden', role !== 'mio');
    populateLoginCascades();
  }

  function populateLoginCascades() {
    const h = State.boot.hierarchy;
    const divs = h.divisions || [];
    $('selDiv').innerHTML = `<option value="">Select Division</option>` + divs.map((d) => `<option value="${d.sap_code}">${esc(d.name)}</option>`).join('');
    if (divs.length) $('selDiv').value = divs[0].sap_code;
    onDivChange();
  }

  function onDivChange() {
    const divSap = $('selDiv').value;
    if (State.loginRole === 'dh') { selectEntity('dh', divSap); return; }
    const zones = (State.boot.hierarchy.zones || []).filter((z) => z.division_sap === divSap);
    $('selZone').innerHTML = `<option value="">Select Zone</option>` + zones.map((z) => `<option value="${z.sap_code}">${esc(z.name)}</option>`).join('');
    if (zones.length) $('selZone').value = zones[0].sap_code;
    onZoneChange();
  }

  function onZoneChange() {
    const zoneSap = $('selZone').value;
    if (State.loginRole === 'zh') { selectEntity('zh', zoneSap); return; }
    const regs = (State.boot.hierarchy.regions || []).filter((r) => r.zone_sap === zoneSap);
    $('selReg').innerHTML = `<option value="">Select Region</option>` + regs.map((r) => `<option value="${r.sap_code}">${esc(r.name)}</option>`).join('');
    if (regs.length) $('selReg').value = regs[0].sap_code;
    onRegChange();
  }

  function onRegChange() {
    const regSap = $('selReg').value;
    if (State.loginRole === 'rh') { selectEntity('rh', regSap); return; }
    const terrs = (State.boot.hierarchy.territories || []).filter((t) => t.region_sap === regSap);
    $('selTerr').innerHTML = `<option value="">Select Territory</option>` + terrs.map((t) => `<option value="${t.sap_code}">${esc(t.name)} (${esc(t.mio_name || t.code)})</option>`).join('');
    if (terrs.length) $('selTerr').value = terrs[0].sap_code;
    selectEntity('mio', $('selTerr').value);
  }

  function selectEntity(role, sap) {
    State.selectedSap = sap || '';
    const prev = $('selectedMemberPreview');
    if (!sap) { prev.classList.add('hidden'); $('pinHintText').textContent = ''; return; }
    let rec = null;
    if (role === 'dh') rec = Maps.divBySap.get(sap);
    else if (role === 'zh') rec = Maps.zoneBySap.get(sap);
    else if (role === 'rh') rec = Maps.regBySap.get(sap);
    else rec = Maps.terrBySap.get(sap);
    if (!rec) { prev.classList.add('hidden'); return; }

    const dispName = role === 'mio' ? (rec.mio_name || rec.name) : (rec.head_name || rec.name);
    const picSap = role === 'mio' ? rec.mio_sap : rec.head_sap;
    const sub = role === 'mio' ? `${rec.name} (${rec.code}) • SAP ${rec.sap_code}` : `${rec.name} • ${rec.head_desig || ''}`;
    prev.innerHTML = `${renderAvatar(picSap, rec.has_pic, dispName, 'avatar-md')}<div><div class="member-title">${esc(dispName)}</div><div class="member-sub">${esc(sub)}</div></div>`;
    prev.classList.remove('hidden');
    $('pinHintText').textContent = rec.phone_hint || 'Last 4 digits';
  }

  function onQuickSearchInput(val) {
    const q = val.trim().toLowerCase();
    const box = $('quickSearchList');
    if (!q) { box.classList.add('hidden'); return; }
    const h = State.boot.hierarchy;
    const bucket = State.loginRole === 'dh' ? h.divisions : State.loginRole === 'zh' ? h.zones : State.loginRole === 'rh' ? h.regions : h.territories;
    const matches = [];
    for (const item of bucket || []) {
      const hay = `${item.sap_code} ${item.code} ${item.name} ${item.mio_name || ''} ${item.mio_sap || ''} ${item.head_name || ''} ${item.head_sap || ''}`.toLowerCase();
      if (hay.includes(q)) matches.push(item);
      if (matches.length >= 12) break;
    }
    if (!matches.length) { box.classList.add('hidden'); return; }
    box.innerHTML = matches.map((m) => {
      const nm = State.loginRole === 'mio' ? (m.mio_name || m.name) : (m.head_name || m.name);
      const pic = State.loginRole === 'mio' ? m.mio_sap : m.head_sap;
      return `<div class="quick-item" data-sap="${m.sap_code}">${renderAvatar(pic, m.has_pic, nm, 'avatar-sm')}<div><div class="member-title">${esc(nm)}</div><div class="member-sub">${esc(m.name)} (${esc(m.sap_code)})</div></div></div>`;
    }).join('');
    box.classList.remove('hidden');
    box.querySelectorAll('.quick-item').forEach((row) => {
      row.addEventListener('click', () => {
        const sap = row.dataset.sap;
        box.classList.add('hidden');
        if (State.loginRole === 'mio') {
          const t = Maps.terrBySap.get(sap);
          if (t) {
            $('selDiv').value = t.division_sap; onDivChange();
            $('selZone').value = t.zone_sap; onZoneChange();
            $('selReg').value = t.region_sap; onRegChange();
            $('selTerr').value = t.sap_code;
          }
        } else if (State.loginRole === 'rh') {
          const r = Maps.regBySap.get(sap);
          if (r) { $('selDiv').value = r.division_sap; onDivChange(); $('selZone').value = r.zone_sap; onZoneChange(); $('selReg').value = r.sap_code; }
        } else if (State.loginRole === 'zh') {
          const z = Maps.zoneBySap.get(sap);
          if (z) { $('selDiv').value = z.division_sap; onDivChange(); $('selZone').value = z.sap_code; }
        } else {
          $('selDiv').value = sap;
        }
        selectEntity(State.loginRole, sap);
        $('pinInput').focus();
      });
    });
  }

  async function submitLogin() {
    const errBox = $('loginErrorBox');
    errBox.classList.add('hidden');
    const targetSap = State.loginRole === 'admin' ? 'ADMIN' : State.selectedSap;
    const pin = $('pinInput').value.trim();
    if (!targetSap || !pin) {
      errBox.textContent = 'Select profile and enter PIN.';
      errBox.classList.remove('hidden');
      return;
    }
    const res = await global.ExiumAdapter.login(State.loginRole, targetSap, pin);
    if (!res.ok) {
      errBox.textContent = res.error || 'Invalid PIN';
      errBox.classList.remove('hidden');
      return;
    }
    State.boot.session = res.session;
    State.scoped = res.scoped;
    State.activeTab = 'main';
    State.simToday = 0;
    State.celebratedOnce = false;
    $('loginModal').classList.add('hidden');
    renderCurrentView();
  }

  /* ==================== CELEBRATION CONFETTI & SHAREABLE CARD ==================== */
  function fireConfetti() {
    const canvas = $('confettiCanvas');
    canvas.classList.remove('hidden');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const ctx = canvas.getContext('2d');
    const colors = ['#2563eb', '#059669', '#f59e0b', '#ec4899', '#7c3aed', '#06b6d4'];
    const parts = Array.from({ length: 90 }, () => ({
      x: Math.random() * canvas.width,
      y: -20 - Math.random() * 140,
      w: 6 + Math.random() * 6,
      h: 4 + Math.random() * 6,
      vx: (Math.random() - 0.5) * 4,
      vy: 3 + Math.random() * 4.5,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.2,
      col: colors[Math.floor(Math.random() * colors.length)]
    }));
    let frame = 0;
    function tick() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const p of parts) {
        p.x += p.vx; p.y += p.vy; p.rot += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.col;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      if (++frame < 130) requestAnimationFrame(tick);
      else canvas.classList.add('hidden');
    }
    requestAnimationFrame(tick);
  }

  function openCelebrateModal(rec, rules, awardEval) {
    const sess = State.boot.session;
    const t = Maps.terrBySap.get(sess.target_sap);
    const pa = rec.p_ach != null ? rec.p_ach : rec.ach;
    const awardOn = hasAwardConfigured(rules);
    const title = rec.ach >= 100
      ? 'Full Month Target Achieved'
      : (awardOn && awardEval.met)
        ? `${rules.award_title || 'MIO Award'} Qualified`
        : `Prorata ${pa.toFixed(1)}% Qualified`;

    $('celebrateBody').innerHTML = `
      ${renderAvatar(sess.sap_pic, sess.has_pic, sess.name, 'avatar-xl')}
      <h3 class="celebrate-title">Congratulations!</h3>
      <div style="font-weight:800;font-size:1.05rem;">${esc(sess.name)}</div>
      <div class="member-sub">${esc(t ? `${t.name} (${t.code})` : sess.title)} • ${fmtMonthLabel(State.selectedMonth)}</div>
      <div class="podium-pills" style="margin:6px 0;">
        <span class="chip chip-blue">${title}</span>
        <span class="chip chip-green">${pa.toFixed(1)}% Prorata</span>
        <span class="chip chip-amber">${rec.clr_days}d Cleared</span>
        ${awardOn && awardEval.met ? `<span class="chip chip-violet">${esc(rules.reward_label || 'Award Qualified')}</span>` : ''}
      </div>
    `;
    $('celebrateModal').classList.remove('hidden');
    fireConfetti();
    $('downloadPosterBtn').onclick = () => downloadPosterCard(sess, t, rec, rules, awardEval);
  }

  async function downloadPosterCard(sess, t, rec, rules, awardEval) {
    const canvas = $('posterCanvas');
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 900, 900);
    grad.addColorStop(0, '#eff6ff');
    grad.addColorStop(0.5, '#ffffff');
    grad.addColorStop(1, '#ecfdf5');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 900, 900);

    // Header band
    const topGrad = ctx.createLinearGradient(0, 0, 900, 180);
    topGrad.addColorStop(0, '#2563eb');
    topGrad.addColorStop(1, '#4f46e5');
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, 900, 170);

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = '800 34px "Plus Jakarta Sans", sans-serif';
    ctx.fillText((State.boot.config && State.boot.config.app_title) || 'Exium MUPS Budget and Sales', 450, 74);
    ctx.font = '700 22px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = '#dbeafe';
    ctx.fillText(fmtMonthLabel(State.selectedMonth), 450, 122);

    // Portrait circle
    const cx = 450, cy = 310, cr = 105;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, cr + 8, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, cr, 0, Math.PI * 2);
    ctx.clip();

    let imgDrawn = false;
    if (sess.has_pic && sess.sap_pic) {
      try {
        const img = new Image();
        img.src = `static/pic/${encodeURIComponent(sess.sap_pic)}.jpg`;
        await new Promise((resolve) => { img.onload = resolve; img.onerror = resolve; });
        if (img.naturalWidth > 0) {
          ctx.drawImage(img, cx - cr, cy - cr, cr * 2, cr * 2);
          imgDrawn = true;
        }
      } catch (_) {}
    }
    if (!imgDrawn) {
      ctx.fillStyle = '#dbeafe';
      ctx.fillRect(cx - cr, cy - cr, cr * 2, cr * 2);
      ctx.fillStyle = '#2563eb';
      ctx.font = '800 72px "Plus Jakarta Sans", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(initials(sess.name), cx, cy);
    }
    ctx.restore();
    ctx.textBaseline = 'alphabetic';

    ctx.fillStyle = '#059669';
    ctx.font = '800 40px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('CONGRATULATIONS', 450, 480);

    ctx.fillStyle = '#0f172a';
    ctx.font = '800 36px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(sess.name || '', 450, 535);

    ctx.fillStyle = '#526077';
    ctx.font = '700 24px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(t ? `${t.name} (${t.code})` : sess.title, 450, 578);

    // 3 Metric boxes
    const pa = rec.p_ach != null ? rec.p_ach : rec.ach;
    const stats = [
      { label: 'Prorata Ach', val: `${pa.toFixed(1)}%`, col: '#2563eb' },
      { label: 'Days Cleared', val: `${rec.clr_days}`, col: '#059669' },
      { label: 'Exium Calls', val: `${rec.ce || 0}`, col: '#d97706' }
    ];
    stats.forEach((st, idx) => {
      const bx = 75 + idx * 260;
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#dbeafe';
      ctx.lineWidth = 3;
      ctx.fillRect(bx, 635, 230, 145);
      ctx.strokeRect(bx, 635, 230, 145);
      ctx.fillStyle = st.col;
      ctx.font = '800 44px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(st.val, bx + 115, 708);
      ctx.fillStyle = '#526077';
      ctx.font = '700 20px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(st.label, bx + 115, 750);
    });

    ctx.fillStyle = awardEval.met ? '#7c3aed' : '#2563eb';
    ctx.font = '800 24px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(awardEval.met ? `${rules.award_title || 'MIO Award'} — ${rules.reward_label || 'Qualified'}` : 'Exium (EXM + EMP)', 450, 845);

    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `Exium_Achievement_${t ? t.code : sess.target_sap}.png`;
    a.click();
  }

  /* ==================== BOOTSTRAP & AUTO 2-HOUR POLLING ==================== */
  async function loadAndRender() {
    try {
      const data = await global.ExiumAdapter.bootstrap();
      State.boot = {
        config: data.config,
        meta: data.meta,
        hierarchy: data.hierarchy,
        calendars: data.calendars,
        leaderboard: data.leaderboard,
        sync_state: data.sync_state,
        session: data.session
      };
      State.scoped = data.scoped || null;
      indexHierarchy(data.hierarchy);
      populateMonthDropdown();
      renderCurrentView();
    } catch (err) {
      $('mainContent').innerHTML = `<div class="card"><div class="error-banner">${esc(err.message || 'Load failed')}</div></div>`;
    }
  }

  function registerPwaAndAutoRefresh() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
    let deferredPrompt = null;
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e;
      $('installAppBtn').classList.remove('hidden');
    });
    $('installAppBtn').addEventListener('click', async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
      $('installAppBtn').classList.add('hidden');
    });

    // Check every 15 minutes whether > 2 hours passed since last_updated_iso, refreshing live cleanly
    setInterval(() => {
      if (!State.boot || !State.boot.meta || !State.boot.meta.last_updated_iso) return;
      const lastMs = Date.parse(State.boot.meta.last_updated_iso);
      const intervalMs = ((State.boot.config && State.boot.config.sync_interval_hours) || 2) * 3600 * 1000;
      if (Date.now() - lastMs >= intervalMs) loadAndRender();
    }, 15 * 60 * 1000);
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('monthSelect').addEventListener('change', (e) => {
      State.selectedMonth = e.target.value;
      State.simToday = 0;
      State.selectedDayIdx = -1;
      renderCurrentView();
    });
    $('openLoginBtn').addEventListener('click', openLoginModal);
    $('closeLoginBtn').addEventListener('click', () => $('loginModal').classList.add('hidden'));
    $('logoutBtn').addEventListener('click', async () => {
      await global.ExiumAdapter.logout();
      State.boot.session = null;
      State.scoped = null;
      State.activeTab = 'main';
      renderCurrentView();
    });
    document.querySelectorAll('#loginRoleTabs .role-tab').forEach((btn) => {
      btn.addEventListener('click', () => setLoginRole(btn.dataset.role));
    });
    $('adminRoleBtn').addEventListener('click', () => setLoginRole('admin'));
    $('backFromAdminBtn').addEventListener('click', () => setLoginRole('mio'));
    $('selDiv').addEventListener('change', onDivChange);
    $('selZone').addEventListener('change', onZoneChange);
    $('selReg').addEventListener('change', onRegChange);
    $('selTerr').addEventListener('change', () => selectEntity('mio', $('selTerr').value));
    $('quickSapInput').addEventListener('input', (e) => onQuickSearchInput(e.target.value));
    $('submitLoginBtn').addEventListener('click', submitLogin);
    $('pinInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitLogin(); });
    $('closeCelebrateBtn').addEventListener('click', () => $('celebrateModal').classList.add('hidden'));
    $('dismissCelebrateBtn').addEventListener('click', () => $('celebrateModal').classList.add('hidden'));

    registerPwaAndAutoRefresh();
    loadAndRender();
  });
})(window);
