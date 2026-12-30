// WR Link — Clinical QC Report main app (ข้อมูลจริงจาก API + Multi-Level L-J + Westgard)
(() => {
  function readSession() {
    try {
      return JSON.parse(localStorage.getItem('bloodgas_qc_session') || 'null');
    } catch {
      return null;
    }
  }

  const session = readSession();
  if (!session || !session.token) {
    try { localStorage.removeItem('bloodgas_qc_session'); } catch {}
    window.location.href = '/login.html';
    return;
  }

  const canWrite = Boolean(session.user?.role && session.user.role !== 'viewer');
  const isAdmin = session.user?.role === 'admin';
  const ADMIN_ONLY_VIEWS = new Set(['materials', 'analytes', 'sources', 'users']);
  const $ = (selector) => document.querySelector(selector);

  let resultsTable = null;
  let summaryTable = null;
  let currentResults = [];
  let summaryData = [];
  let options = null;
  let currentDetail = null;
  let currentCompareLevels = null;
  let detailChartMode = 'single';
  let hospitalInfo = { appName: 'WR Link', hospitalName: '' };
  let lastFocusedDetailTrigger = null;
  let activeResultsTab = 'table';
  let aggLjMode = 'level';
  let aggLjSelectedTest = 'All';
  let aggLjShowLines = true;
  let detailLjShowLines = true;
  let aggYoudenPair = '1-2';
  let detailYoudenPair = '1-2';
  const aggLjEnabledLevels = new Set(['1', '2', '3']);
  let aggLjPlottedRows = [];

  let resultsAbort = null;
  let summaryAbort = null;
  let detailAbort = null;
  let compareAbort = null;

  const escapeHtml = (value) => String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

  const fmt = (value, decimals = 2) => {
    if (value === null || value === undefined || value === '') return '—';
    const num = Number(value);
    return Number.isFinite(num) ? num.toFixed(decimals) : '—';
  };

  const decimalsOf = (test) => ({
    'pH(T)': 3, pH: 3, 'pCO2(T)': 1, pCO2: 1, 'pO2(T)': 1, pO2: 1,
    Hct: 1, 'Na+': 1, Na: 1, 'K+': 2, K: 2, 'Cl-': 1, Cl: 1,
    'Ca++': 2, iCa: 2, Glu: 1, Lac: 2, tHb: 1, sO2: 1
  }[test] ?? 2);

  const abl90Label = (test) => ({
    'pH(T)': 'pH (T)', 'pCO2(T)': 'pCO₂ (T)', 'pO2(T)': 'pO₂ (T)',
    'K+': 'cK⁺', 'Na+': 'cNa⁺', 'Ca++': 'cCa²⁺', 'Cl-': 'cCl⁻',
    Glu: 'cGlu', Lac: 'cLac', tHb: 'ctHb', sO2: 'sO₂'
  }[test] || test || '—');

  const displayResult = (row) => (
    row.resultText || (row.result === null || row.result === undefined ? '—' : fmt(row.result, decimalsOf(row.test)))
  );

  const parseLevelNum = (val) => {
    if (val === null || val === undefined || val === '') return null;
    const direct = Number(val);
    if (Number.isInteger(direct) && direct >= 1 && direct <= 3) return direct;
    const m = String(val).match(/([1-3])/);
    return m ? Number(m[1]) : null;
  };

  const levelColor = (lvl) => ({ '1': '#1d63dc', '2': '#059669', '3': '#7c3aed' }[String(parseLevelNum(lvl) ?? lvl)] || '#0891b2');
  const levelFullLabel = (lvl) => {
    const n = parseLevelNum(lvl);
    return ({ 1: 'Level 1 (Low)', 2: 'Level 2 (Normal)', 3: 'Level 3 (High)' }[n] || (lvl ? `Level ${lvl}` : '—'));
  };
  const levelChipHtml = (val) => {
    const n = parseLevelNum(val);
    if (n) return `<span class="level-chip level-${n}">L${n}</span>`;
    if (val === null || val === undefined || val === '') return '<span class="text-muted">—</span>';
    return `<span class="level-chip">${escapeHtml(val)}</span>`;
  };

  // สัญลักษณ์กราฟมาตรฐานสากลแยกตาม Level: L1=วงกลม, L2=สี่เหลี่ยม, L3=สามเหลี่ยม
  function svgLevelMarker(lvl, cx, cy, r, fill, extraAttrs, tipHtml) {
    const n = parseLevelNum(lvl);
    if (n === 2) {
      const s = r * 1.75;
      return `<rect x="${(cx - s / 2).toFixed(2)}" y="${(cy - s / 2).toFixed(2)}" width="${s.toFixed(2)}" height="${s.toFixed(2)}" rx="1.2" fill="${fill}" ${extraAttrs}><title>${tipHtml}</title></rect>`;
    }
    if (n === 3) {
      const h = r * 1.35;
      const w = r * 1.3;
      const pts = `${cx.toFixed(2)},${(cy - h).toFixed(2)} ${(cx - w).toFixed(2)},${(cy + h * 0.85).toFixed(2)} ${(cx + w).toFixed(2)},${(cy + h * 0.85).toFixed(2)}`;
      return `<polygon points="${pts}" fill="${fill}" ${extraAttrs}><title>${tipHtml}</title></polygon>`;
    }
    return `<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${r}" fill="${fill}" ${extraAttrs}><title>${tipHtml}</title></circle>`;
  }

  // แยกเลข Lot หลัก (เช่น S9030^1865090 -> 1865090) เพื่อไม่ให้ต่าง Level ใน Lot เดียวกันถูกนับว่าเปลี่ยน Lot
  function baseLotNumber(lotStr) {
    const raw = String(lotStr || '').trim();
    if (!raw || raw === '-') return '';
    const parts = raw.split('^');
    return (parts[parts.length - 1] || raw).trim();
  }

  // สร้างเส้นแนวตั้งแสดงจุดเปลี่ยน Lot น้ำยาบนแกน X (CLSI C24 Lot Change Marker)
  function buildLotChangeMarkers(items, xOf, top, plotH, getLot) {
    if (!Array.isArray(items) || items.length < 2) return { html: '', count: 0 };
    let prevLot = '';
    const markers = [];
    items.forEach((item, idx) => {
      const lot = baseLotNumber(getLot(item));
      if (!lot) return;
      if (prevLot && lot !== prevLot) {
        const xMid = (xOf(idx - 1) + xOf(idx)) / 2;
        markers.push({ x: xMid, lot, idx });
      }
      prevLot = lot;
    });
    const html = markers.map((m) => {
      const label = `Lot ${m.lot.slice(-10)}`;
      const tagW = Math.max(46, label.length * 5.6 + 10);
      return `<g class="lot-change-marker">
        <line x1="${m.x.toFixed(2)}" y1="${top}" x2="${m.x.toFixed(2)}" y2="${(top + plotH).toFixed(2)}" stroke="#6366f1" stroke-width="1.35" stroke-dasharray="4 3" opacity="0.88"/>
        <rect x="${(m.x - tagW / 2).toFixed(2)}" y="${(top + 2).toFixed(2)}" width="${tagW.toFixed(1)}" height="14" rx="3" fill="#eef2ff" stroke="#818cf8" stroke-width="0.9"/>
        <text x="${m.x.toFixed(2)}" y="${(top + 11.5).toFixed(2)}" text-anchor="middle" fill="#4338ca" font-size="8.5" font-weight="700">${escapeHtml(label)}</text>
      </g>`;
    }).join('');
    return { html, count: markers.length };
  }

  // ประเมิน Cross-Level Westgard (2-2s / 2of3-2s / R-4s ข้าม Level ในรอบตรวจเดียวกัน) ฝั่งหน้าเว็บ
  function computeCrossLevelAlerts(plotted) {
    if (!Array.isArray(plotted) || plotted.length < 2) return [];
    const byGroup = new Map();
    plotted.forEach((p) => {
      const lvl = parseLevelNum(p.row?.level);
      if (!lvl || p.z === null || !Number.isFinite(p.z)) return;
      const gKey = `${p.row?.instrumentCode || p.row?.deviceId || ''}||${p.row?.test || ''}`;
      if (!byGroup.has(gKey)) byGroup.set(gKey, []);
      const ts = Date.parse(String(p.row?.sampleDate || '').trim().replace(' ', 'T'));
      byGroup.get(gKey).push({
        test: p.row?.test || '',
        level: lvl,
        z: Number(p.z),
        ts,
        sampleDate: p.row?.sampleDate || '',
        dateKey: p.dateKey || String(p.row?.sampleDate || '').slice(0, 10)
      });
    });

    const alerts = [];
    const windowMs = 60 * 60 * 1000;
    byGroup.forEach((items) => {
      items.sort((a, b) => (Number.isFinite(a.ts) && Number.isFinite(b.ts) ? a.ts - b.ts : a.sampleDate.localeCompare(b.sampleDate)));
      const runs = [];
      items.forEach((it) => {
        let target = null;
        for (let i = runs.length - 1; i >= 0; i--) {
          const r = runs[i];
          if (r.byLevel.has(it.level)) continue;
          const sameWin = Number.isFinite(it.ts) && Number.isFinite(r.lastTs)
            ? Math.abs(it.ts - r.lastTs) <= windowMs
            : it.dateKey && it.dateKey === r.dateKey;
          if (sameWin) { target = r; break; }
          if (Number.isFinite(it.ts) && Number.isFinite(r.lastTs) && it.ts - r.lastTs > windowMs) break;
        }
        if (!target) {
          target = { runTime: it.sampleDate || it.dateKey, dateKey: it.dateKey, lastTs: it.ts, test: it.test, byLevel: new Map() };
          runs.push(target);
        }
        target.byLevel.set(it.level, it);
        if (Number.isFinite(it.ts)) target.lastTs = it.ts;
      });

      runs.forEach((run) => {
        const entries = [...run.byLevel.values()].sort((a, b) => a.level - b.level);
        if (entries.length < 2) return;
        const high = entries.filter((e) => e.z >= 2);
        const low = entries.filter((e) => e.z <= -2);
        if (high.length && low.length) {
          const aff = [...high, ...low];
          alerts.push({
            test: run.test,
            runTime: run.runTime,
            code: 'R-4s(XL)',
            errorType: 'Random Error',
            levels: aff.map((e) => e.level)
          });
        }
        if (high.length >= 2) {
          alerts.push({
            test: run.test,
            runTime: run.runTime,
            code: entries.length >= 3 ? '2of3-2s' : '2-2s(XL)',
            errorType: 'Systematic Error (+2SD)',
            levels: high.map((e) => e.level)
          });
        }
        if (low.length >= 2) {
          alerts.push({
            test: run.test,
            runTime: run.runTime,
            code: entries.length >= 3 ? '2of3-2s' : '2-2s(XL)',
            errorType: 'Systematic Error (−2SD)',
            levels: low.map((e) => e.level)
          });
        }
      });
    });
    return alerts;
  }

  // จับคู่จุด 2 Level ในรอบตรวจเดียวกันสำหรับ Youden Plot
  function pairYoudenPoints(items, levelX, levelY) {
    const byGroup = new Map();
    items.forEach((it) => {
      const lvl = parseLevelNum(it.level);
      if (lvl !== levelX && lvl !== levelY) return;
      if (it.z === null || it.z === undefined || !Number.isFinite(Number(it.z))) return;
      const gKey = `${it.instrument || ''}||${it.test || ''}`;
      if (!byGroup.has(gKey)) byGroup.set(gKey, { x: [], y: [] });
      const ts = Date.parse(String(it.sampleDate || '').trim().replace(' ', 'T'));
      const entry = { ...it, z: Number(it.z), ts, dateKey: String(it.sampleDate || '').slice(0, 10) };
      if (lvl === levelX) byGroup.get(gKey).x.push(entry);
      else byGroup.get(gKey).y.push(entry);
    });

    const pairs = [];
    const windowMs = 6 * 60 * 60 * 1000;
    byGroup.forEach(({ x, y }) => {
      x.sort((a, b) => (Number.isFinite(a.ts) && Number.isFinite(b.ts) ? a.ts - b.ts : String(a.sampleDate).localeCompare(String(b.sampleDate))));
      y.sort((a, b) => (Number.isFinite(a.ts) && Number.isFinite(b.ts) ? a.ts - b.ts : String(a.sampleDate).localeCompare(String(b.sampleDate))));
      const usedY = new Set();
      x.forEach((px) => {
        let bestIdx = -1;
        let bestDiff = Infinity;
        y.forEach((py, idx) => {
          if (usedY.has(idx)) return;
          const diff = Number.isFinite(px.ts) && Number.isFinite(py.ts)
            ? Math.abs(px.ts - py.ts)
            : (px.dateKey && px.dateKey === py.dateKey ? 0 : Infinity);
          if (diff <= windowMs && diff < bestDiff) {
            bestDiff = diff;
            bestIdx = idx;
          }
        });
        if (bestIdx >= 0) {
          usedY.add(bestIdx);
          pairs.push({ x: px, y: y[bestIdx], sampleDate: px.sampleDate || y[bestIdx].sampleDate });
        }
      });
    });
    pairs.sort((a, b) => String(a.sampleDate || '').localeCompare(String(b.sampleDate || '')));
    return pairs;
  }

  // วาดกราฟ Youden Plot มาตรฐานสากล (CLSI / Bio-Rad Unity / CAP)
  function renderYoudenPlotSvg(svg, legendEl, pairs, { levelX, levelY, title, showLines = true, width = 820, height = 360, onPointClick }) {
    if (!svg) return;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    if (!pairs.length) {
      svg.innerHTML = `<text x="${width / 2}" y="${height / 2}" text-anchor="middle" fill="#748398">ไม่พบคู่ข้อมูล Level ${levelX} และ Level ${levelY} ในรอบตรวจเดียวกันสำหรับสร้าง Youden Plot</text>`;
      if (legendEl) legendEl.innerHTML = '';
      return;
    }

    const padTop = 30;
    const padBottom = 46;
    const plotSize = Math.min(height - padTop - padBottom, width - 220);
    const left = Math.round((width - plotSize) / 2);
    const top = padTop;
    const maxAbs = Math.max(...pairs.flatMap((p) => [Math.abs(p.x.z), Math.abs(p.y.z)]), 0);
    const span = Math.max(3.6, Math.min(5.0, maxAbs * 1.15));
    const clamp = (v) => Math.max(-span + 0.08, Math.min(span - 0.08, v));
    const xOf = (z) => left + ((clamp(z) + span) / (2 * span)) * plotSize;
    const yOf = (z) => top + ((span - clamp(z)) / (2 * span)) * plotSize;

    // โซนควบคุม Youden: แดง (>3SD) → เหลือง (2–3SD) → เขียว (±2SD)
    const bx3 = xOf(-3); const by3 = yOf(3); const bw3 = xOf(3) - xOf(-3); const bh3 = yOf(-3) - yOf(3);
    const bx2 = xOf(-2); const by2 = yOf(2); const bw2 = xOf(2) - xOf(-2); const bh2 = yOf(-2) - yOf(2);
    const zones = `
      <rect x="${left}" y="${top}" width="${plotSize}" height="${plotSize}" fill="#fbeaea"/>
      <rect x="${bx3}" y="${by3}" width="${bw3}" height="${bh3}" fill="#fdf4e3" stroke="#d98a8a" stroke-width="1.2" stroke-dasharray="4 3"/>
      <rect x="${bx2}" y="${by2}" width="${bw2}" height="${bh2}" fill="#eaf5ee" stroke="#e6b96a" stroke-width="1.2"/>`;

    // เส้นแกน 0SD และเส้นทแยงมุม 45° (Systematic Bias) + −45° (Random Error)
    const axes = `
      <line x1="${left}" y1="${yOf(0)}" x2="${left + plotSize}" y2="${yOf(0)}" stroke="#94a3b8" stroke-width="1"/>
      <line x1="${xOf(0)}" y1="${top}" x2="${xOf(0)}" y2="${top + plotSize}" stroke="#94a3b8" stroke-width="1"/>
      <line x1="${xOf(-span)}" y1="${yOf(-span)}" x2="${xOf(span)}" y2="${yOf(span)}" stroke="#2563eb" stroke-width="1.3" stroke-dasharray="5 4" opacity="0.75"/>
      <line x1="${xOf(-span)}" y1="${yOf(span)}" x2="${xOf(span)}" y2="${yOf(-span)}" stroke="#94a3b8" stroke-width="1" stroke-dasharray="3 4" opacity="0.65"/>`;

    // ป้ายแกน X / Y (-3SD .. +3SD)
    const ticks = [-3, -2, -1, 0, 1, 2, 3].map((v) => {
      const lbl = v === 0 ? '0' : `${v > 0 ? '+' : '−'}${Math.abs(v)}`;
      return `<text x="${xOf(v)}" y="${top + plotSize + 15}" text-anchor="middle" fill="#5d707f" font-size="9.5" font-weight="600">${lbl}SD</text>`
        + `<text x="${left - 8}" y="${yOf(v) + 3.5}" text-anchor="end" fill="#5d707f" font-size="9.5" font-weight="600">${lbl}SD</text>`;
    }).join('');

    // ป้ายบอกความหมาย 4 มุม (มาตรฐาน Youden Plot)
    const quadLabels = `
      <text x="${left + plotSize - 6}" y="${top + 13}" text-anchor="end" fill="#1d4ed8" font-size="8.5" font-weight="700">+Systematic Bias (45°)</text>
      <text x="${left + 6}" y="${top + plotSize - 6}" text-anchor="start" fill="#1d4ed8" font-size="8.5" font-weight="700">−Systematic Bias (45°)</text>
      <text x="${left + 6}" y="${top + 13}" text-anchor="start" fill="#b45309" font-size="8.5" font-weight="600">Random / L${levelY} High</text>
      <text x="${left + plotSize - 6}" y="${top + plotSize - 6}" text-anchor="end" fill="#b45309" font-size="8.5" font-weight="600">Random / L${levelX} High</text>`;

    // เส้นเชื่อมจุดตามลำดับเวลา (เมื่อเปิด checkbox)
    const trail = showLines && pairs.length > 1
      ? `<polyline points="${pairs.map((p) => `${xOf(p.x.z).toFixed(2)},${yOf(p.y.z).toFixed(2)}`).join(' ')}" fill="none" stroke="#334155" stroke-width="1.4" opacity="0.55"/>`
      : '';

    const dots = pairs.map((p, idx) => {
      const zx = p.x.z; const zy = p.y.z;
      const isOut = Math.abs(zx) > 3 || Math.abs(zy) > 3
        || (Math.abs(zx) >= 2 && Math.abs(zy) >= 2);
      const isWarn = !isOut && (Math.abs(zx) >= 2 || Math.abs(zy) >= 2);
      const color = isOut ? '#d64545' : isWarn ? '#e8a13c' : '#059669';
      const errNote = isOut
        ? (Math.sign(zx) === Math.sign(zy) ? 'Systematic Error (2-2s / Bias)' : 'Random Error (R-4s)')
        : isWarn ? 'Warning (1-2s)' : 'In Control';
      const tip = escapeHtml(
        `${p.sampleDate || '—'}\n${p.x.test ? `${abl90Label(p.x.test)} (${p.x.test})\n` : ''}L${levelX}: ${p.x.displayVal ?? fmt(p.x.value, 2)} (Z = ${zx >= 0 ? '+' : ''}${fmt(zx, 2)} SD)\nL${levelY}: ${p.y.displayVal ?? fmt(p.y.value, 2)} (Z = ${zy >= 0 ? '+' : ''}${fmt(zy, 2)} SD)\nการแปลผล: ${errNote}`
      );
      return `<circle data-youden-idx="${idx}" cx="${xOf(zx).toFixed(2)}" cy="${yOf(zy).toFixed(2)}" r="${isOut ? 5.2 : 4.4}" fill="${color}" stroke="#ffffff" stroke-width="1.2" style="cursor:pointer"><title>${tip}</title></circle>`;
    }).join('');

    const axisTitles = `
      <text x="${left + plotSize / 2}" y="${top - 10}" text-anchor="middle" fill="#334a62" font-size="10.5" font-weight="700">${escapeHtml(title)}</text>
      <text x="${left + plotSize / 2}" y="${height - 8}" text-anchor="middle" fill="#334a62" font-size="10" font-weight="700">${escapeHtml(levelFullLabel(levelX))} — Z-Score (SDI)</text>
      <text x="${left - 44}" y="${top + plotSize / 2}" transform="rotate(-90 ${left - 44} ${top + plotSize / 2})" text-anchor="middle" fill="#334a62" font-size="10" font-weight="700">${escapeHtml(levelFullLabel(levelY))} — Z-Score (SDI)</text>`;

    svg.innerHTML = `${zones}<rect x="${left}" y="${top}" width="${plotSize}" height="${plotSize}" fill="none" stroke="#8fa0b2" stroke-width="1"/>${axes}${quadLabels}${ticks}${trail}${dots}${axisTitles}`;

    if (onPointClick) {
      svg.querySelectorAll('circle[data-youden-idx]').forEach((el) => {
        el.addEventListener('click', () => {
          const idx = Number(el.dataset.youdenIdx);
          if (Number.isInteger(idx) && pairs[idx]) onPointClick(pairs[idx]);
        });
      });
    }

    if (legendEl) {
      legendEl.innerHTML = `
        <span><i class="sw-dot" style="background:#059669"></i>In Control (≤2SD)</span>
        <span><i class="sw-dot" style="background:#e8a13c"></i>Warning (2–3SD)</span>
        <span><i class="sw-dot" style="background:#d64545"></i>Out / Systematic or Random Error</span>
        <span><i class="sw-diag-line"></i>แนว 45° (Systematic Bias)</span>
        <span><i class="sw-line" style="background:#e6b96a"></i>กรอบ ±2SD</span>
        <span><i class="sw-line" style="background:#d98a8a"></i>กรอบ ±3SD</span>`;
    }
  }

  async function loadAppInfo() {
    try {
      const res = await fetch('/api/app-info');
      const json = await res.json().catch(() => null);
      if (json?.data) {
        hospitalInfo = { appName: json.data.appName || 'WR Link', hospitalName: json.data.hospitalName || '', hospitalCode: json.data.hospitalCode || null, source: json.data.source || '' };
        const chip = $('#hospitalChip');
        const label = $('#hospitalNameLabel');
        const footerHosp = $('#footerHospital');
        if (hospitalInfo.hospitalName && label && chip) {
          label.textContent = hospitalInfo.hospitalName;
          chip.classList.remove('hidden');
          chip.title = hospitalInfo.hospitalCode
            ? `${hospitalInfo.hospitalName} (${hospitalInfo.hospitalCode})`
            : hospitalInfo.hospitalName;
        }
        if (hospitalInfo.hospitalName && footerHosp) {
          footerHosp.textContent = `${hospitalInfo.hospitalName} · © 2026 WR Link System`;
        }
      }
    } catch {
      // ignore non-critical header info error
    }
  }

  // ---------- API helper ----------
  async function api(path, { method = 'GET', body, signal } = {}) {
    let response;
    try {
      response = await fetch(path, {
        method,
        signal,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          Authorization: `Bearer ${session.token}`
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw new Error('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้ กรุณาลองใหม่อีกครั้ง');
    }

    const result = await response.json().catch(() => null);
    if (response.status === 401) {
      try { localStorage.removeItem('bloodgas_qc_session'); } catch {}
      window.location.href = '/login.html';
      throw new Error('session หมดอายุ');
    }
    if (!response.ok || !result || result.status === 'error') {
      throw new Error(result?.message || (response.status >= 500 ? 'ระบบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง' : 'เกิดข้อผิดพลาด'));
    }
    return result;
  }

  function toast(message, isError = false) {
    const element = $('#toast');
    if (!element) return;
    element.textContent = message;
    element.classList.toggle('toast-error', isError);
    element.classList.remove('hidden');
    clearTimeout(element._timer);
    element._timer = setTimeout(() => element.classList.add('hidden'), 3200);
  }

  function syncBodyScroll() {
    const anyModalOpen = !$('#qcDetailModal')?.classList.contains('hidden')
      || !$('#formModal')?.classList.contains('hidden');
    document.body.style.overflow = anyModalOpen ? 'hidden' : '';
  }

  function getFocusable(container) {
    if (!container) return [];
    return [...container.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.offsetParent !== null);
  }

  // ---------- header user ----------
  (function initUser() {
    const roles = { admin: 'Administrator', qc_manager: 'QC Manager', operator: 'Operator', viewer: 'Viewer' };
    const nameEl = $('#userName');
    const roleEl = $('#userRole');
    const avatarEl = $('#userAvatar');
    const todayEl = $('#todayLabel');
    const displayName = session.user?.name || session.user?.username || '—';
    if (nameEl) nameEl.textContent = displayName;
    if (roleEl) roleEl.textContent = roles[session.user?.role] || session.user?.role || '—';
    if (avatarEl) avatarEl.textContent = (displayName === '—' ? 'U' : displayName).slice(0, 2).toUpperCase();
    if (todayEl) {
      todayEl.textContent = new Date().toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' });
    }
    document.querySelectorAll('[data-admin-only="true"]').forEach((el) => {
      el.classList.toggle('hidden', !isAdmin);
    });
  })();

  // ---------- page font scale (100% / 125% / 150% — ขยายเฉพาะตัวอักษร ไม่ขยายโครงสร้างหน้าจอ) ----------
  (function initPageZoom() {
    const VALID_ZOOMS = new Set(['100', '125', '150']);
    const STORAGE_KEY = 'wrlink_page_zoom';
    const selectEl = $('#pageZoomSelect');

    function applyZoom(val) {
      const zoomVal = VALID_ZOOMS.has(String(val)) ? String(val) : '100';
      document.documentElement.style.zoom = '';
      document.body.classList.remove('font-scale-125', 'font-scale-150');
      if (zoomVal === '125') document.body.classList.add('font-scale-125');
      else if (zoomVal === '150') document.body.classList.add('font-scale-150');
      if (selectEl && selectEl.value !== zoomVal) selectEl.value = zoomVal;
      try { localStorage.setItem(STORAGE_KEY, zoomVal); } catch {}
      requestAnimationFrame(() => {
        if (!$('#resultsView')?.classList.contains('hidden')) resultsTable?.redraw(true);
        if (!$('#summaryView')?.classList.contains('hidden')) summaryTable?.redraw(true);
        if (!$('#labReceiveView')?.classList.contains('hidden')) window.LabReceiveUI?.redraw();
      });
    }

    let saved = '100';
    try { saved = localStorage.getItem(STORAGE_KEY) || '100'; } catch {}
    applyZoom(saved);

    selectEl?.addEventListener('change', () => applyZoom(selectEl.value));
  })();

  // ---------- UI theme switcher (Legacy default / Modern) ----------
  (function initThemeSwitcher() {
    const VALID_THEMES = new Set(['modern', 'legacy']);
    const STORAGE_KEY = 'wrlink_ui_theme';
    const selectEl = $('#themeSelect');

    function applyTheme(val) {
      const theme = VALID_THEMES.has(String(val)) ? String(val) : 'legacy';
      document.body.classList.toggle('theme-legacy', theme === 'legacy');
      if (selectEl && selectEl.value !== theme) selectEl.value = theme;
      try { localStorage.setItem(STORAGE_KEY, theme); } catch {}
      requestAnimationFrame(() => {
        if (!$('#resultsView')?.classList.contains('hidden')) resultsTable?.redraw(true);
        if (!$('#summaryView')?.classList.contains('hidden')) summaryTable?.redraw(true);
        if (!$('#labReceiveView')?.classList.contains('hidden')) window.LabReceiveUI?.redraw();
      });
    }

    let saved = 'legacy';
    try { saved = localStorage.getItem(STORAGE_KEY) || 'legacy'; } catch {}
    applyTheme(saved);

    selectEl?.addEventListener('change', () => applyTheme(selectEl.value));
  })();

  // ---------- view switching ----------
  function setView(view) {
    if (ADMIN_ONLY_VIEWS.has(view) && !isAdmin) {
      toast('เมนูตั้งค่าสำหรับผู้ดูแลระบบ (Admin) เท่านั้น', true);
      return;
    }
    const titles = {
      results: ['QC Results', 'QC RESULTS'],
      summary: ['QC Summary', 'QC SUMMARY'],
      labReceive: ['จัดการรับผล Lab', 'LAB RESULT MANAGEMENT'],
      materials: ['ตั้งค่าน้ำยาควบคุม / Lot', 'SETTINGS · CONTROL MATERIALS'],
      analytes: ['ตั้งค่า Tests & เกณฑ์', 'SETTINGS · TESTS & CRITERIA'],
      sources: ['ตั้งค่าแหล่งข้อมูล', 'SETTINGS · DATA SOURCES'],
      users: ['จัดการผู้ใช้', 'SETTINGS · USERS']
    };
    document.querySelectorAll('.view-panel').forEach((panel) => panel.classList.add('hidden'));
    const target = $(`#${view}View`);
    if (target) target.classList.remove('hidden');
    const [title, kicker] = titles[view] || titles.results;
    const titleEl = $('#pageTitle');
    const kickerEl = $('#pageKicker');
    if (titleEl) titleEl.textContent = title;
    if (kickerEl) kickerEl.textContent = kicker;

    document.querySelectorAll('.nav-item').forEach((item) => {
      const isActive = item.dataset.view === view;
      item.classList.toggle('active', isActive);
      item.setAttribute('aria-current', isActive ? 'page' : 'false');
    });

    if (view === 'results') {
      loadResults();
      if (activeResultsTab === 'table') {
        requestAnimationFrame(() => resultsTable?.redraw(true));
      } else {
        renderAggregateLeveyJennings(currentResults);
      }
    } else if (view === 'summary') {
      loadSummary();
      requestAnimationFrame(() => summaryTable?.redraw(true));
    } else if (view === 'labReceive') {
      window.LabReceiveUI?.init();
    } else if (window.SettingsUI) {
      window.SettingsUI.render(view);
    }
  }

  document.querySelectorAll('.nav-item').forEach((item) => {
    item.addEventListener('click', () => {
      setView(item.dataset.view);
      if (window.innerWidth <= 960) {
        $('.sidebar')?.classList.remove('open');
        $('#mobileMenu')?.setAttribute('aria-expanded', 'false');
      }
    });
  });

  // ---------- filters ----------
  function populateSelect(selectEl, values, allLabel) {
    if (!selectEl) return;
    const previousValue = selectEl.value;
    selectEl.innerHTML = '';
    const allOption = document.createElement('option');
    allOption.value = 'All';
    allOption.textContent = allLabel;
    selectEl.appendChild(allOption);

    values.forEach((item) => {
      const option = document.createElement('option');
      option.value = String(item.value ?? '');
      option.textContent = String(item.label ?? item.value ?? '');
      selectEl.appendChild(option);
    });

    if (previousValue && [...selectEl.options].some((opt) => opt.value === previousValue)) {
      selectEl.value = previousValue;
    }
  }

  async function loadOptions() {
    const result = await api('/api/settings/options');
    options = result.data || {};
    populateSelect(
      $('#instrumentFilter'),
      (options.instruments || []).map((i) => ({ value: i.code, label: i.code })),
      'All instruments'
    );
    const lots = options.lots || [];
    const lotNumberCounts = new Map();
    lots.forEach((l) => lotNumberCounts.set(l.lot_number, (lotNumberCounts.get(l.lot_number) || 0) + 1));
    populateSelect(
      $('#lotFilter'),
      lots.map((l) => {
        const useControlLot = (lotNumberCounts.get(l.lot_number) || 0) > 1 && l.qc_name;
        return {
          value: useControlLot ? l.qc_name : l.lot_number,
          label: l.qc_name && l.qc_name !== l.lot_number ? `${l.lot_number} — ${l.qc_name}` : l.lot_number
        };
      }),
      'All lots'
    );
    populateSelect(
      $('#facilityFilter'),
      (options.facilities || []).map((f) => ({ value: f, label: f })),
      'All'
    );
    populateSelect(
      $('#testFilter'),
      (options.tests || []).map((t) => ({ value: t.code, label: t.code })),
      'All'
    );
    const sortedLevels = [...new Set((options.levels || [])
      .map((level) => parseLevelNum(level) ?? level)
      .filter((level) => level !== null && level !== undefined && level !== ''))]
      .sort((a, b) => Number(a) - Number(b) || String(a).localeCompare(String(b)));
    populateSelect(
      $('#levelFilter'),
      sortedLevels.map((level) => ({ value: String(level), label: levelFullLabel(level) })),
      'All levels'
    );
  }

  function validateDateRange() {
    const from = $('#filterFrom')?.value || '';
    const to = $('#filterTo')?.value || '';
    if (from && to && from > to) {
      toast('วันที่เริ่มต้นต้องไม่มากกว่าวันที่สิ้นสุด', true);
      return false;
    }
    return true;
  }

  // ---------- QC Results ----------
  function statusFormatter(cell) {
    const value = cell.getValue() || '—';
    const cls = value === 'Pass' ? 'status-pass' : value === 'Out' ? 'status-out' : 'status-review';
    return `<span class="status-badge ${cls}">${escapeHtml(value)}</span>`;
  }

  function flagsFormatter(cell) {
    const flags = cell.getValue() || [];
    if (!flags.length) return '<span class="text-muted">—</span>';
    const reject = flags.some((f) => f !== '1-2s');
    return flags.map((f) => `<span class="rule-flag ${reject ? 'rule-flag-reject' : 'rule-flag-warn'}">${escapeHtml(f)}</span>`).join(' ');
  }

  const applyBtn = $('#applyFilters');
  const resetBtn = $('#resetFilters');
  const defaultApplyBtnHtml = applyBtn ? applyBtn.innerHTML : 'Apply filters <span>→</span>';

  function setResultsLoading(loading) {
    if (applyBtn) {
      applyBtn.disabled = loading;
      applyBtn.setAttribute('aria-busy', loading ? 'true' : 'false');
      if (loading) applyBtn.textContent = 'กำลังโหลด...';
      else applyBtn.innerHTML = defaultApplyBtnHtml;
    }
    if (resetBtn) resetBtn.disabled = loading;
  }

  async function loadResults() {
    if (!validateDateRange()) return;
    resultsAbort?.abort();
    const controller = new AbortController();
    resultsAbort = controller;

    setResultsLoading(true);
    try {
      const params = new URLSearchParams({
        instrument: $('#instrumentFilter')?.value || 'All',
        lot: $('#lotFilter')?.value || 'All',
        facility: $('#facilityFilter')?.value || 'All',
        test: $('#testFilter')?.value || 'All',
        level: $('#levelFilter')?.value || 'All',
        status: $('#statusFilter')?.value || 'All',
        from: $('#filterFrom')?.value || '',
        to: $('#filterTo')?.value || ''
      });
      const result = await api(`/api/qc/results?${params}`, { signal: controller.signal });
      if (resultsAbort !== controller) return;
      buildResultsTable(result.data || []);
      renderStatCards(result.meta || {});
    } catch (error) {
      if (error?.name === 'AbortError') return;
      toast(error.message || 'โหลดรายการผล QC ไม่สำเร็จ', true);
    } finally {
      if (resultsAbort === controller) setResultsLoading(false);
    }
  }

  function renderStatCards(meta) {
    const totalEl = $('#totalResults');
    const noteEl = $('#totalResultsNote');
    const passRateEl = $('#passRateValue');
    const reviewEl = $('#needsReviewValue');
    const activeDevices = $('#activeDevicesValue');
    const sourceNote = $('#resultsSourceNote');

    if (totalEl) totalEl.textContent = meta.total ?? 0;
    if (noteEl) noteEl.textContent = meta.firstDate ? `${meta.firstDate} → ${meta.lastDate}` : 'ข้อมูลในช่วงเวลาที่เลือก';
    if (passRateEl) passRateEl.textContent = meta.passRate === null || meta.passRate === undefined ? '—' : `${meta.passRate}%`;
    if (reviewEl) reviewEl.textContent = meta.review ?? 0;
    if (activeDevices) activeDevices.textContent = meta.activeDevices ?? 0;
    if (sourceNote && meta.source) {
      sourceNote.textContent = meta.source === 'labdb'
        ? 'ข้อมูลจริงจากฐานข้อมูล HI Lab (read-only)'
        : 'ข้อมูลจากฐานข้อมูลจริง';
    }
  }

  function buildResultsTable(rows) {
    currentResults = rows;
    if (!resultsTable) {
      resultsTable = new Tabulator('#resultsTable', {
        layout: 'fitDataStretch',
        height: '450px',
        placeholder: 'ไม่พบข้อมูล — ลองปรับตัวกรองหรือช่วงวันที่',
        data: rows,
        rowFormatter: (row) => {
          const element = row.getElement();
          element.setAttribute('role', 'button');
          element.tabIndex = 0;
          element.onclick = (event) => {
            if (event.target.closest('select,input,a') || (event.target.closest('button') && !event.target.closest('.detail-link'))) {
              return;
            }
            openQcDetail(row.getData());
          };
          element.onkeydown = (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              openQcDetail(row.getData());
            }
          };
        },
        columns: [
          { title: 'Sample date / time', field: 'sampleDate', minWidth: 148 },
          { title: 'Instrument', field: 'instrumentCode', minWidth: 92 },
          { title: 'Facility', field: 'facility', minWidth: 110 },
          { title: 'Lot', field: 'controlLot', minWidth: 90 },
          {
            title: 'Level',
            field: 'level',
            hozAlign: 'center',
            formatter: (cell) => levelChipHtml(cell.getValue())
          },
          {
            title: 'ABL90 parameter',
            field: 'test',
            hozAlign: 'center',
            formatter: (cell) => {
              const val = cell.getValue() || '';
              return `<button class="detail-link" type="button" title="Source: ${escapeHtml(val)}">${escapeHtml(abl90Label(val))}</button><br><small class="text-muted">${escapeHtml(val)}</small>`;
            }
          },
          {
            title: 'Result',
            field: 'result',
            hozAlign: 'right',
            formatter: (cell) => `<b>${escapeHtml(displayResult(cell.getData()))}</b>`
          },
          { title: 'Unit', field: 'uom', hozAlign: 'center' },
          { title: 'Reference range', field: 'range', minWidth: 130 },
          { title: 'Z', field: 'zScore', hozAlign: 'right', formatter: (cell) => escapeHtml(fmt(cell.getValue(), 2)) },
          { title: 'Rule flags', field: 'ruleFlags', minWidth: 120, formatter: flagsFormatter },
          { title: 'Status', field: 'interpretation', hozAlign: 'center', formatter: statusFormatter },
          { title: 'Device ID', field: 'deviceId' }
        ]
      });
    } else {
      resultsTable.replaceData(rows);
    }
    const countEl = $('#resultCount');
    if (countEl) countEl.textContent = rows.length;
    if (activeResultsTab === 'lj') {
      renderAggregateLeveyJennings(rows);
    }
  }

  // ---------- Results Table-Card Tabs & Aggregate Levey-Jennings ----------
  function setResultsTab(tab) {
    activeResultsTab = tab === 'lj' ? 'lj' : 'table';
    document.querySelectorAll('.card-tab[data-results-tab]').forEach((btn) => {
      const isActive = btn.dataset.resultsTab === activeResultsTab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    $('#resultsPanelTable')?.classList.toggle('hidden', activeResultsTab !== 'table');
    $('#resultsPanelLj')?.classList.toggle('hidden', activeResultsTab !== 'lj');

    if (activeResultsTab === 'table') {
      requestAnimationFrame(() => resultsTable?.redraw(true));
    } else {
      renderAggregateLeveyJennings(currentResults);
    }
  }

  function parseRangeText(rangeText) {
    if (!rangeText || typeof rangeText !== 'string') return null;
    const match = rangeText.match(/(-?\d+(?:\.\d+)?)\s*[-–—~]\s*(-?\d+(?:\.\d+)?)/);
    if (!match) return null;
    const low = Number(match[1]);
    const high = Number(match[2]);
    if (!Number.isFinite(low) || !Number.isFinite(high) || high <= low) return null;
    return { low, high };
  }

  function buildAggregatePoints(rows) {
    const sorted = [...(rows || [])].sort((a, b) => {
      const da = String(a.sampleDate || '');
      const db = String(b.sampleDate || '');
      if (da !== db) return da.localeCompare(db);
      return Number(a.id || 0) - Number(b.id || 0);
    });

    // คำนวณค่าเฉลี่ยและ SD สำรองต่อกลุ่ม (instrument + test + level + lot) เผื่อแถวที่ไม่มี zScore/refRange
    const groupValues = new Map();
    sorted.forEach((row) => {
      const num = row.result === null || row.result === undefined || row.result === '' ? NaN : Number(row.result);
      if (!Number.isFinite(num)) return;
      const key = `${row.instrumentCode || ''}||${row.test || ''}||${row.level ?? ''}||${row.controlLot || row.lotNumber || ''}`;
      if (!groupValues.has(key)) groupValues.set(key, []);
      groupValues.get(key).push(num);
    });

    const groupStats = new Map();
    groupValues.forEach((vals, key) => {
      if (vals.length < 2) return;
      const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
      const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / (vals.length - 1);
      const sd = Math.sqrt(variance);
      if (Number.isFinite(sd) && sd > 0) groupStats.set(key, { mean, sd });
    });

    const plotted = [];
    let skipped = 0;

    sorted.forEach((row) => {
      const num = row.result === null || row.result === undefined || row.result === '' ? NaN : Number(row.result);
      let z = null;
      let mean = null;
      let sd = null;
      let zSource = null;

      if (row.zScore !== null && row.zScore !== undefined && row.zScore !== '' && Number.isFinite(Number(row.zScore))) {
        z = Number(row.zScore);
        zSource = 'api';
      }

      if (Number.isFinite(num)) {
        const hasRef = row.refLow !== null && row.refLow !== undefined && row.refHigh !== null && row.refHigh !== undefined
          && Number.isFinite(Number(row.refLow)) && Number.isFinite(Number(row.refHigh)) && Number(row.refHigh) > Number(row.refLow);
        const parsedRange = !hasRef ? parseRangeText(row.range) : null;
        if (hasRef) {
          mean = (Number(row.refLow) + Number(row.refHigh)) / 2;
          sd = (Number(row.refHigh) - Number(row.refLow)) / 4;
          if (z === null && sd > 0) { z = (num - mean) / sd; zSource = 'ref'; }
        } else if (parsedRange) {
          mean = (parsedRange.low + parsedRange.high) / 2;
          sd = (parsedRange.high - parsedRange.low) / 4;
          if (z === null && sd > 0) { z = (num - mean) / sd; zSource = 'ref'; }
        } else if (z === null) {
          const key = `${row.instrumentCode || ''}||${row.test || ''}||${row.level ?? ''}||${row.controlLot || row.lotNumber || ''}`;
          const fallback = groupStats.get(key);
          if (fallback) {
            mean = fallback.mean;
            sd = fallback.sd;
            z = (num - mean) / sd;
            zSource = 'calc';
          }
        }
      }

      if (z === null || !Number.isFinite(z)) {
        skipped++;
        return;
      }

      const absZ = Math.abs(z);
      const isOut = row.interpretation === 'Out' || absZ > 3;
      const isWarn = !isOut && (row.interpretation === 'Review' || absZ > 2);
      plotted.push({
        row,
        num,
        z,
        mean,
        sd,
        zSource,
        isOut,
        isWarn,
        dateKey: String(row.sampleDate || '').slice(0, 10)
      });
    });

    return { plotted, skipped };
  }

  function renderAggregateLeveyJennings(rows) {
    const svg = $('#aggLjChart');
    const statsEl = $('#aggLjStats');
    const legendEl = $('#aggLjLegend');
    const scopeEl = $('#aggLjScope');
    const breakdownEl = $('#aggLjBreakdown');
    const compareEl = $('#aggLjCompareTable');
    const testSelect = $('#aggLjTestSelect');
    const levelToggleBar = $('#aggLjLevelToggles');
    const youdenPairSel = $('#aggYoudenPair');
    const crossBar = $('#aggCrossLevelBar');
    if (!svg) return;

    // อัปเดตตัวเลือก Parameter ในแท็บกราฟ
    const allTestsInRows = [...new Set((rows || []).map((r) => r.test).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    if (testSelect) {
      const prev = aggLjSelectedTest;
      testSelect.innerHTML = '<option value="All">ทุก Parameter</option>'
        + allTestsInRows.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(abl90Label(t))} (${escapeHtml(t)})</option>`).join('');
      if (prev !== 'All' && allTestsInRows.includes(prev)) {
        testSelect.value = prev;
      } else {
        aggLjSelectedTest = 'All';
        testSelect.value = 'All';
      }
    }

    if (levelToggleBar) {
      levelToggleBar.classList.toggle('hidden', aggLjMode !== 'level');
    }
    if (youdenPairSel) {
      youdenPairSel.classList.toggle('hidden', aggLjMode !== 'youden');
    }

    const filteredByTest = aggLjSelectedTest === 'All'
      ? (rows || [])
      : (rows || []).filter((r) => r.test === aggLjSelectedTest);

    const { plotted: allPlotted, skipped } = buildAggregatePoints(filteredByTest);

    // ประเมินและแสดงแถบ Cross-Level Westgard (CLSI C24)
    if (crossBar) {
      const crossAlerts = computeCrossLevelAlerts(allPlotted);
      const hasMultiLevel = new Set(allPlotted.map((p) => parseLevelNum(p.row.level)).filter(Boolean)).size >= 2;
      if (!allPlotted.length || !hasMultiLevel) {
        crossBar.classList.add('hidden');
      } else {
        crossBar.classList.remove('hidden');
        crossBar.classList.toggle('has-alert', crossAlerts.length > 0);
        if (!crossAlerts.length) {
          crossBar.innerHTML = '<span class="cl-label">Cross-Level Westgard (CLSI C24):</span> <span class="rule-flag rule-flag-ok">ผ่านเกณฑ์ (ไม่พบ 2-2s / 2of3-2s / R-4s ข้าม Level)</span>';
        } else {
          const chips = crossAlerts.slice(0, 6).map((a) => (
            `<span class="rule-flag rule-flag-reject" title="${escapeHtml(`${a.runTime} · ${a.errorType}`)}">${escapeHtml(a.code)} · ${escapeHtml(abl90Label(a.test))} (L${a.levels.join('/L')})</span>`
          )).join('');
          const more = crossAlerts.length > 6 ? `<span class="text-muted">+${crossAlerts.length - 6} รายการ</span>` : '';
          crossBar.innerHTML = `<span class="cl-label">Cross-Level Westgard Alert (${crossAlerts.length}):</span> ${chips} ${more}`;
        }
      }
    }
    const plotted = aggLjMode === 'level'
      ? allPlotted.filter((p) => {
          const n = parseLevelNum(p.row.level);
          return !n || aggLjEnabledLevels.has(String(n));
        })
      : allPlotted;

    aggLjPlottedRows = plotted.map((p) => p.row);

    const uniqueTests = new Set(plotted.map((p) => p.row.test).filter(Boolean));
    const uniqueLevels = new Set(plotted.map((p) => String(parseLevelNum(p.row.level) ?? p.row.level ?? '')).filter(Boolean));
    const uniqueInstruments = new Set(plotted.map((p) => p.row.instrumentCode || p.row.deviceId).filter(Boolean));

    if (scopeEl) {
      scopeEl.textContent = plotted.length
        ? `N = ${plotted.length} จุด · ${uniqueTests.size} parameters · ${uniqueLevels.size || 1} levels · ${uniqueInstruments.size || 1} เครื่อง (Z-Score / SDI · CLSI C24)`
        : 'เปรียบเทียบ Level 1 / 2 / 3 บนกราฟเดียวกัน (Z-Score / SDI · CLSI C24)';
    }

    // สร้างตารางเปรียบเทียบ Level 1 / 2 / 3 เสมอจาก allPlotted (ตาม parameter ที่เลือก)
    if (compareEl) {
      const singleTestMode = uniqueTests.size === 1 || aggLjSelectedTest !== 'All';
      const refTest = aggLjSelectedTest !== 'All' ? aggLjSelectedTest : [...uniqueTests][0];
      const dec = refTest ? decimalsOf(refTest) : 2;
      const levelRowsHtml = [1, 2, 3].map((lvl) => {
        const items = allPlotted.filter((p) => parseLevelNum(p.row.level) === lvl);
        if (!items.length) {
          return `<tr class="is-empty">
            <td><span class="level-chip level-${lvl}">L${lvl}</span> <span class="lvl-sub">${escapeHtml(levelFullLabel(lvl).replace(/^Level \d /, ''))}</span></td>
            <td class="num">0</td><td class="num">—</td><td class="num">—</td><td class="num">—</td><td class="num">—</td><td class="num">—</td><td><span class="text-muted">ไม่มีข้อมูล</span></td>
          </tr>`;
        }
        const zList = items.map((i) => i.z);
        const mZ = zList.reduce((s, v) => s + v, 0) / zList.length;
        const sdZ = zList.length > 1 ? Math.sqrt(zList.reduce((s, v) => s + (v - mZ) ** 2, 0) / (zList.length - 1)) : null;
        const vals = items.map((i) => i.num).filter(Number.isFinite);
        const calcMean = singleTestMode && vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : null;
        const calcSd = singleTestMode && vals.length > 1 ? Math.sqrt(vals.reduce((s, v) => s + (v - calcMean) ** 2, 0) / (vals.length - 1)) : null;
        const calcCv = calcMean && calcSd !== null ? (calcSd / Math.abs(calcMean)) * 100 : null;
        const passC = items.filter((i) => !i.isOut && !i.isWarn).length;
        const warnC = items.filter((i) => i.isWarn).length;
        const outC = items.filter((i) => i.isOut).length;
        const passRate = Math.round((passC / items.length) * 1000) / 10;
        const statusCls = outC ? 'status-out' : warnC ? 'status-review' : 'status-pass';
        const statusTxt = outC ? `Out (${outC})` : warnC ? `Review (${warnC})` : 'In Control';
        const sdiSign = mZ >= 0 ? '+' : '';
        return `<tr>
          <td><span class="level-chip level-${lvl}">L${lvl}</span> <span class="lvl-sub">${escapeHtml(levelFullLabel(lvl).replace(/^Level \d /, ''))}</span></td>
          <td class="num"><b>${escapeHtml(items.length)}</b></td>
          <td class="num">${calcMean !== null ? `${escapeHtml(fmt(calcMean, dec))}${calcSd !== null ? ` ± ${escapeHtml(fmt(calcSd, dec + 1))}` : ''}` : '<span class="text-muted">หลาย Test</span>'}</td>
          <td class="num">${calcCv !== null ? `${escapeHtml(fmt(calcCv, 2))}%` : '—'}</td>
          <td class="num"><b>${sdiSign}${escapeHtml(fmt(mZ, 2))} SD</b>${sdZ !== null ? ` <small class="text-muted">(±${escapeHtml(fmt(sdZ, 2))})</small>` : ''}</td>
          <td class="num"><span class="positive">${passC}</span> / <span class="orange-text">${warnC}</span> / <span class="red-text">${outC}</span></td>
          <td class="num"><b>${escapeHtml(passRate)}%</b></td>
          <td><span class="status-badge ${statusCls}">${escapeHtml(statusTxt)}</span></td>
        </tr>`;
      }).join('');
      compareEl.innerHTML = `<table class="level-compare-table">
        <thead>
          <tr>
            <th>QC Level</th>
            <th class="num">N</th>
            <th class="num">Calc Mean ± SD${singleTestMode && refTest ? ` (${escapeHtml(abl90Label(refTest))})` : ''}</th>
            <th class="num">CV %</th>
            <th class="num">Mean SDI (Z)</th>
            <th class="num">Pass / Rev / Out</th>
            <th class="num">Pass Rate</th>
            <th>สถานะ</th>
          </tr>
        </thead>
        <tbody>${levelRowsHtml}</tbody>
      </table>`;
    }

    if (!plotted.length) {
      if (statsEl) statsEl.innerHTML = '';
      if (legendEl) legendEl.innerHTML = '';
      if (breakdownEl) breakdownEl.innerHTML = '<p class="text-muted">ไม่มีข้อมูลเพียงพอสำหรับสร้างกราฟย่อย</p>';
      svg.innerHTML = '<text x="410" y="165" text-anchor="middle" fill="#748398">ไม่พบข้อมูลที่เลือกสำหรับสร้างกราฟ Levey-Jennings</text>';
      return;
    }

    // คำนวณสถิติรวม
    const zVals = plotted.map((p) => p.z);
    const meanZ = zVals.reduce((s, v) => s + v, 0) / zVals.length;
    const sdZ = zVals.length > 1
      ? Math.sqrt(zVals.reduce((s, v) => s + (v - meanZ) ** 2, 0) / (zVals.length - 1))
      : 0;
    const outCount = plotted.filter((p) => p.isOut).length;
    const warnCount = plotted.filter((p) => p.isWarn).length;
    const inControlCount = plotted.length - outCount - warnCount;
    const inControlPct = Math.round((inControlCount / plotted.length) * 1000) / 10;

    if (statsEl) {
      statsEl.innerHTML = `
        <div class="agg-lj-stat-item"><span>จุดที่พล็อต (N)</span><strong>${escapeHtml(plotted.length)}${skipped ? ` <small class="text-muted">(ข้าม ${escapeHtml(skipped)})</small>` : ''}</strong></div>
        <div class="agg-lj-stat-item"><span>Mean Z (SDI)</span><strong>${meanZ >= 0 ? '+' : ''}${escapeHtml(fmt(meanZ, 2))} SD</strong></div>
        <div class="agg-lj-stat-item"><span>SD ของ Z</span><strong>${escapeHtml(fmt(sdZ, 2))}</strong></div>
        <div class="agg-lj-stat-item is-pass"><span>In Control (≤2SD)</span><strong>${escapeHtml(inControlCount)} (${escapeHtml(inControlPct)}%)</strong></div>
        <div class="agg-lj-stat-item is-warn"><span>Warning (2–3SD)</span><strong>${escapeHtml(warnCount)}</strong></div>
        <div class="agg-lj-stat-item is-out"><span>Out (&gt;3SD)</span><strong>${escapeHtml(outCount)}</strong></div>`;
    }

    const singleGroup = aggLjMode !== 'level' && uniqueTests.size === 1 && uniqueLevels.size <= 1
      && plotted.every((p) => p.mean !== null && p.sd !== null && Math.abs(p.mean - plotted[0].mean) < 1e-6 && Math.abs(p.sd - plotted[0].sd) < 1e-6);
    const singleDecimals = singleGroup ? decimalsOf(plotted[0].row.test) : 2;
    const singleMean = singleGroup ? plotted[0].mean : 0;
    const singleSd = singleGroup ? plotted[0].sd : 1;

    // โหมด Youden Plot (เปรียบเทียบ Bias ระหว่าง 2 Level พร้อมกันตามมาตรฐาน CLSI / CAP)
    if (aggLjMode === 'youden') {
      const [lx, ly] = String(aggYoudenPair || '1-2').split('-').map(Number);
      const youdenItems = allPlotted.map((p) => ({
        level: parseLevelNum(p.row.level),
        z: p.z,
        value: p.num,
        displayVal: `${displayResult(p.row)} ${p.row.uom || ''}`.trim(),
        test: p.row.test,
        instrument: p.row.instrumentCode || p.row.deviceId || '',
        sampleDate: p.row.sampleDate,
        row: p.row
      }));
      const pairs = pairYoudenPoints(youdenItems, lx, ly);
      const yTitle = aggLjSelectedTest !== 'All'
        ? `Youden Plot — ${abl90Label(aggLjSelectedTest)} (Level ${lx} vs Level ${ly} · N=${pairs.length} คู่)`
        : `Youden Plot — Level ${lx} vs Level ${ly} (N=${pairs.length} คู่)`;
      renderYoudenPlotSvg(svg, legendEl, pairs, {
        levelX: lx,
        levelY: ly,
        title: yTitle,
        showLines: aggLjShowLines,
        width: 820,
        height: 350,
        onPointClick: (pair) => { if (pair?.x?.row) openQcDetail(pair.x.row); }
      });
    } else {
    svg.setAttribute('viewBox', '0 0 820 330');
    const width = 820; const height = 330; const left = 64; const right = 54; const top = 24; const bottom = 62;
    const plotW = width - left - right; const plotH = height - top - bottom;
    const maxAbsZ = Math.max(...zVals.map((v) => Math.abs(v)), 0);
    const spanZ = Math.max(3.6, Math.min(5.2, maxAbsZ * 1.12));
    const clampZ = (zVal) => Math.max(-spanZ + 0.08, Math.min(spanZ - 0.08, zVal));

    const xOf = (idx) => left + (plotted.length <= 1 ? plotW / 2 : (idx / (plotted.length - 1)) * plotW);
    const yOf = (zVal) => top + ((spanZ - clampZ(zVal)) / (2 * spanZ)) * plotH;
    const hLine = (zVal, color, dash = '', strokeWidth = 1) =>
      `<line x1="${left}" y1="${yOf(zVal)}" x2="${width - right}" y2="${yOf(zVal)}" stroke="${color}" stroke-width="${strokeWidth}" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`;

    const bands = `
      <rect x="${left}" y="${top}" width="${plotW}" height="${Math.max(0, yOf(3) - top)}" fill="#fbeaea"/>
      <rect x="${left}" y="${yOf(3)}" width="${plotW}" height="${Math.max(0, yOf(2) - yOf(3))}" fill="#fdf4e3"/>
      <rect x="${left}" y="${yOf(2)}" width="${plotW}" height="${Math.max(0, yOf(-2) - yOf(2))}" fill="#eaf5ee"/>
      <rect x="${left}" y="${yOf(-2)}" width="${plotW}" height="${Math.max(0, yOf(-3) - yOf(-2))}" fill="#fdf4e3"/>
      <rect x="${left}" y="${yOf(-3)}" width="${plotW}" height="${Math.max(0, top + plotH - yOf(-3))}" fill="#fbeaea"/>`;

    const guides = [
      { z: 3, tag: '+3SD', color: '#d98a8a' },
      { z: 2, tag: '+2SD', color: '#e6b96a' },
      { z: 1, tag: '+1SD', color: '#c9d6e2' },
      { z: 0, tag: 'Mean', color: '#2e7cf6' },
      { z: -1, tag: '−1SD', color: '#c9d6e2' },
      { z: -2, tag: '−2SD', color: '#e6b96a' },
      { z: -3, tag: '−3SD', color: '#d98a8a' }
    ].map((g) => {
      const leftLabel = singleGroup ? fmt(singleMean + g.z * singleSd, singleDecimals) : (g.z === 0 ? '0 SD' : `${g.z > 0 ? '+' : '−'}${Math.abs(g.z)}SD`);
      return `${hLine(g.z, g.color, g.z === 0 ? '6 4' : '', g.z === 0 || Math.abs(g.z) >= 2 ? 1.3 : 1)}`
        + `<text x="${left - 7}" y="${yOf(g.z) + 3.5}" text-anchor="end" fill="#5d707f" font-size="9.5" font-weight="600">${escapeHtml(leftLabel)}</text>`
        + `<text x="${width - right + 6}" y="${yOf(g.z) + 3.5}" text-anchor="start" fill="${g.color === '#c9d6e2' ? '#9aa6b5' : g.color}" font-size="8.5" font-weight="700">${escapeHtml(g.tag)}</text>`;
    }).join('');

    const step = Math.max(1, Math.ceil(plotted.length / 8));
    const xLabels = plotted
      .map((item, idx) => ({ item, idx }))
      .filter(({ idx }) => idx % step === 0 || idx === plotted.length - 1)
      .map(({ item, idx }) => {
        const labelText = escapeHtml(String(item.row.sampleDate || '').slice(5, 16));
        return `<text x="${xOf(idx)}" y="${height - 14}" transform="rotate(-40 ${xOf(idx)} ${height - 14})" text-anchor="end" fill="#8493a5" font-size="9.5">${labelText}</text>`;
      }).join('');

    let linesHtml = '';
    let dotsHtml = '';

    if (aggLjMode === 'level') {
      const byLevel = new Map();
      plotted.forEach((p, idx) => {
        const lvl = String(parseLevelNum(p.row.level) ?? p.row.level ?? '—');
        if (!byLevel.has(lvl)) byLevel.set(lvl, []);
        byLevel.get(lvl).push({ ...p, idx });
      });

      [...byLevel.entries()].sort((a, b) => Number(a[0]) - Number(b[0]) || a[0].localeCompare(b[0])).forEach(([lvl, items]) => {
        const color = levelColor(lvl);
        if (aggLjShowLines && items.length > 1) {
          let polyPts = '';
          if (uniqueTests.size === 1 || items.length <= 60) {
            polyPts = items.map((it) => `${xOf(it.idx)},${yOf(it.z)}`).join(' ');
          } else {
            const buckets = new Map();
            items.forEach((it) => {
              const bKey = it.dateKey || String(it.idx);
              if (!buckets.has(bKey)) buckets.set(bKey, { sumIdx: 0, sumZ: 0, n: 0 });
              const b = buckets.get(bKey);
              b.sumIdx += it.idx; b.sumZ += it.z; b.n++;
            });
            polyPts = [...buckets.values()].map((b) => `${xOf(b.sumIdx / b.n)},${yOf(b.sumZ / b.n)}`).join(' ');
          }
          if (polyPts) {
            linesHtml += `<polyline points="${polyPts}" fill="none" stroke="${color}" stroke-width="1.9" opacity="0.82"/>`;
          }
        }
        items.forEach((it) => {
          const cx = xOf(it.idx);
          const cy = yOf(it.z);
          const r = it.isOut ? 5.2 : 4.2;
          const halo = it.isOut
            ? `<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${(r + 3.2).toFixed(1)}" fill="none" stroke="#d64545" stroke-width="1.6" opacity="0.85"/>`
            : it.isWarn
              ? `<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${(r + 2.8).toFixed(1)}" fill="none" stroke="#e8a13c" stroke-width="1.4" opacity="0.85"/>`
              : '';
          const stroke = it.isOut ? 'stroke="#8f2020" stroke-width="1.4"' : 'stroke="#ffffff" stroke-width="1.1"';
          const tip = escapeHtml(
            `${it.row.sampleDate || '—'}\n${abl90Label(it.row.test)} (${it.row.test}) · ${levelFullLabel(it.row.level)}\nเครื่อง: ${it.row.instrumentCode || it.row.deviceId || '—'} · Lot: ${it.row.controlLot || it.row.lotNumber || '—'}\nค่า: ${displayResult(it.row)} ${it.row.uom || ''}\nZ (SDI) = ${it.z >= 0 ? '+' : ''}${fmt(it.z, 2)} SD · สถานะ: ${it.row.interpretation || '—'}\n(คลิกเพื่อดูรายละเอียด)`
          );
          dotsHtml += halo + svgLevelMarker(lvl, cx, cy, r, color, `data-row-idx="${it.idx}" ${stroke}`, tip);
        });
      });

      if (legendEl) {
        const lvlChips = [...byLevel.keys()]
          .sort((a, b) => Number(a) - Number(b) || a.localeCompare(b))
          .map((lvl) => {
            const shapeCls = lvl === '2' ? 'shape-square' : lvl === '3' ? 'shape-triangle' : 'shape-circle';
            return `<span><i class="lvl-shape ${shapeCls}" style="--lvl-color:${levelColor(lvl)}"></i>${escapeHtml(levelFullLabel(lvl))}</span>`;
          })
          .join('');
        legendEl.innerHTML = `${lvlChips}
          <span><i class="sw-ring sw-ring-warn"></i>Warning (2–3SD)</span>
          <span><i class="sw-ring sw-ring-out"></i>Out (&gt;3SD)</span>
          <span><i class="sw-line" style="background:#2e7cf6"></i>Mean (0 SD)</span>
          <span><i class="sw-line" style="background:#e6b96a"></i>±2SD</span>
          <span><i class="sw-line" style="background:#d98a8a"></i>±3SD</span>`;
      }
    } else {
      if (aggLjShowLines && plotted.length > 1) {
        if (singleGroup || plotted.length <= 60) {
          const polyPts = plotted.map((p, idx) => `${xOf(idx)},${yOf(p.z)}`).join(' ');
          linesHtml = `<polyline points="${polyPts}" fill="none" stroke="#2b4a68" stroke-width="1.6" opacity="0.75"/>`;
        } else {
          const dayBuckets = new Map();
          plotted.forEach((p, idx) => {
            const bKey = p.dateKey || String(idx);
            if (!dayBuckets.has(bKey)) dayBuckets.set(bKey, { sumIdx: 0, sumZ: 0, n: 0 });
            const b = dayBuckets.get(bKey);
            b.sumIdx += idx; b.sumZ += p.z; b.n++;
          });
          const avgPts = [...dayBuckets.values()].map((b) => ({
            x: xOf(b.sumIdx / b.n),
            y: yOf(b.sumZ / b.n)
          }));
          if (avgPts.length > 1) {
            linesHtml += `<polyline points="${avgPts.map((pt) => `${pt.x},${pt.y}`).join(' ')}" fill="none" stroke="#1d63dc" stroke-width="2" opacity="0.85"/>`;
          }
        }
      }

      dotsHtml = plotted.map((p, idx) => {
        const color = p.isOut ? '#d64545' : p.isWarn ? '#e8a13c' : '#2b4a68';
        const r = p.isOut ? 4.8 : p.isWarn ? 4.1 : (plotted.length > 180 ? 2.8 : 3.6);
        const stroke = p.isOut ? 'stroke="#8f2020" stroke-width="1.4"' : p.isWarn ? 'stroke="#b57a17" stroke-width="1.1"' : '';
        const tip = escapeHtml(
          `${p.row.sampleDate || '—'}\n${abl90Label(p.row.test)} (${p.row.test}) · ${levelFullLabel(p.row.level)}\nเครื่อง: ${p.row.instrumentCode || p.row.deviceId || '—'} · Lot: ${p.row.controlLot || p.row.lotNumber || '—'}\nค่า: ${displayResult(p.row)} ${p.row.uom || ''}\nZ (SDI) = ${p.z >= 0 ? '+' : ''}${fmt(p.z, 2)} SD · สถานะ: ${p.row.interpretation || '—'}\n(คลิกเพื่อดูรายละเอียด)`
        );
        return `<circle data-row-idx="${idx}" cx="${xOf(idx)}" cy="${yOf(p.z)}" r="${r}" fill="${color}" ${stroke} opacity="${plotted.length > 250 && !p.isOut && !p.isWarn ? '0.72' : '0.95'}"><title>${tip}</title></circle>`;
      }).join('');

      if (legendEl) {
        legendEl.innerHTML = `
          <span><i class="sw-dot" style="background:#2b4a68"></i>In control (≤2SD)</span>
          <span><i class="sw-dot" style="background:#e8a13c"></i>Warning (2–3SD)</span>
          <span><i class="sw-dot" style="background:#d64545"></i>Out (&gt;3SD)</span>
          ${!singleGroup ? '<span><i class="sw-line" style="background:#1d63dc"></i>เส้นค่าเฉลี่ย Z รายวัน</span>' : ''}
          <span><i class="sw-line" style="background:#2e7cf6"></i>Mean (0 SD)</span>
          <span><i class="sw-line" style="background:#e6b96a"></i>±2SD</span>
          <span><i class="sw-line" style="background:#d98a8a"></i>±3SD</span>`;
      }
    }

    const headerLabel = aggLjMode === 'level'
      ? (aggLjSelectedTest !== 'All'
          ? `${abl90Label(aggLjSelectedTest)} — เปรียบเทียบ Level 1 / 2 / 3 (Z-Score / SDI)`
          : 'Multi-Level Comparison (Level 1 / 2 / 3) — Z-Score (SDI)')
      : (singleGroup
          ? `${abl90Label(plotted[0].row.test)} · ${levelFullLabel(plotted[0].row.level)}${plotted[0].row.uom ? ` (${plotted[0].row.uom})` : ''}`
          : 'Aggregate Z-Score (SDI) — รวมทุก Parameter / Level ที่กรอง');

    const lotMarkers = buildLotChangeMarkers(plotted, xOf, top, plotH, (p) => p.row?.lotNumber || p.row?.controlLot || '');
    if (lotMarkers.count > 0 && legendEl) {
      legendEl.innerHTML += '<span><i class="sw-lot-line"></i>เปลี่ยน Lot น้ำยา</span>';
    }

    svg.innerHTML = `${bands}
      <rect x="${left}" y="${top}" width="${plotW}" height="${plotH}" fill="none" stroke="#8fa0b2" stroke-width="1"/>
      ${guides}
      ${lotMarkers.html}
      <text x="${left}" y="${top - 8}" fill="#334a62" font-size="10" font-weight="700">${escapeHtml(headerLabel)}</text>
      ${linesHtml}
      ${dotsHtml}
      ${xLabels}`;

    svg.querySelectorAll('[data-row-idx]').forEach((marker) => {
      marker.addEventListener('click', () => {
        const idx = Number(marker.dataset.rowIdx);
        if (Number.isInteger(idx) && aggLjPlottedRows[idx]) {
          openQcDetail(aggLjPlottedRows[idx]);
        }
      });
    });
    } // end else (non-youden)

    // การ์ดกราฟย่อยแยกตาม Parameter + Level
    if (breakdownEl) {
      const groups = new Map();
      plotted.forEach((p) => {
        const gKey = `${p.row.test || '—'}||${parseLevelNum(p.row.level) ?? p.row.level ?? ''}`;
        if (!groups.has(gKey)) groups.set(gKey, []);
        groups.get(gKey).push(p);
      });

      const sortedGroups = [...groups.entries()].sort((a, b) => {
        const [ta, la] = a[0].split('||');
        const [tb, lb] = b[0].split('||');
        return ta.localeCompare(tb) || (Number(la) - Number(lb));
      });

      const miniReps = [];
      breakdownEl.innerHTML = sortedGroups.map(([, items], gIdx) => {
        const latest = items[items.length - 1].row;
        miniReps.push(latest);
        const gMeanZ = items.reduce((s, it) => s + it.z, 0) / items.length;
        const gOut = items.filter((it) => it.isOut).length;
        const gWarn = items.filter((it) => it.isWarn).length;
        const badgeCls = gOut ? 'status-out' : gWarn ? 'status-review' : 'status-pass';
        const badgeText = gOut ? `Out ${gOut}` : gWarn ? `Review ${gWarn}` : 'Pass';
        const lColor = levelColor(latest.level);

        const mw = 220; const mh = 62; const mPadX = 6; const mPadY = 4;
        const mW = mw - mPadX * 2; const mH = mh - mPadY * 2;
        const mSpan = 4.0;
        const mx = (i) => mPadX + (items.length <= 1 ? mW / 2 : (i / (items.length - 1)) * mW);
        const my = (zVal) => mPadY + ((mSpan - Math.max(-mSpan + 0.1, Math.min(mSpan - 0.1, zVal))) / (2 * mSpan)) * mH;
        const mPoly = items.map((it, i) => `${mx(i)},${my(it.z)}`).join(' ');
        const mDots = items.map((it, i) => {
          const c = it.isOut ? '#d64545' : it.isWarn ? '#e8a13c' : lColor;
          return `<circle cx="${mx(i)}" cy="${my(it.z)}" r="${it.isOut ? 2.8 : 2.1}" fill="${c}"/>`;
        }).join('');

        return `<button type="button" class="agg-lj-mini-card" data-mini-idx="${gIdx}">
          <div class="agg-lj-mini-head">
            <span class="agg-lj-mini-title">
              <span>${escapeHtml(abl90Label(latest.test))}</span>
              ${levelChipHtml(latest.level)}
            </span>
            <span class="status-badge ${badgeCls}">${escapeHtml(badgeText)}</span>
          </div>
          <svg class="agg-lj-mini-svg" viewBox="0 0 ${mw} ${mh}" aria-hidden="true">
            <rect x="0" y="0" width="${mw}" height="${my(3)}" fill="#fbeaea"/>
            <rect x="0" y="${my(3)}" width="${mw}" height="${my(2) - my(3)}" fill="#fdf4e3"/>
            <rect x="0" y="${my(2)}" width="${mw}" height="${my(-2) - my(2)}" fill="#eaf5ee"/>
            <rect x="0" y="${my(-2)}" width="${mw}" height="${my(-3) - my(-2)}" fill="#fdf4e3"/>
            <rect x="0" y="${my(-3)}" width="${mw}" height="${mh - my(-3)}" fill="#fbeaea"/>
            <line x1="0" y1="${my(0)}" x2="${mw}" y2="${my(0)}" stroke="#2e7cf6" stroke-width="0.9" stroke-dasharray="3 2"/>
            <line x1="0" y1="${my(2)}" x2="${mw}" y2="${my(2)}" stroke="#e6b96a" stroke-width="0.7"/>
            <line x1="0" y1="${my(-2)}" x2="${mw}" y2="${my(-2)}" stroke="#e6b96a" stroke-width="0.7"/>
            ${items.length > 1 ? `<polyline points="${mPoly}" fill="none" stroke="${lColor}" stroke-width="1.3" opacity="0.8"/>` : ''}
            ${mDots}
          </svg>
          <div class="agg-lj-mini-meta">
            <span>N=${escapeHtml(items.length)} · Mean Z: ${gMeanZ >= 0 ? '+' : ''}${escapeHtml(fmt(gMeanZ, 2))}</span>
            <span>${escapeHtml(latest.instrumentCode || latest.deviceId || '—')}</span>
          </div>
        </button>`;
      }).join('');

      breakdownEl.querySelectorAll('.agg-lj-mini-card[data-mini-idx]').forEach((card) => {
        card.addEventListener('click', () => {
          const idx = Number(card.dataset.miniIdx);
          if (Number.isInteger(idx) && miniReps[idx]) openQcDetail(miniReps[idx]);
        });
      });
    }
  }

  // ---------- QC Summary ----------
  async function loadSummary() {
    if (!validateDateRange()) return;
    summaryAbort?.abort();
    const controller = new AbortController();
    summaryAbort = controller;

    try {
      const params = new URLSearchParams({
        from: $('#filterFrom')?.value || '',
        to: $('#filterTo')?.value || '',
        instrument: $('#instrumentFilter')?.value || 'All',
        lot: $('#lotFilter')?.value || 'All',
        test: $('#testFilter')?.value || 'All',
        level: $('#levelFilter')?.value || 'All',
        status: $('#statusFilter')?.value || 'All',
        facility: $('#facilityFilter')?.value || 'All'
      });
      const result = await api(`/api/qc/summary?${params}`, { signal: controller.signal });
      if (summaryAbort !== controller) return;

      summaryData = result.data || [];
      const total = summaryData.reduce((sum, row) => sum + Number(row.total || 0), 0);
      const pass = summaryData.reduce((sum, row) => sum + Number(row.pass || 0), 0);
      const rate = total ? Math.round((pass / total) * 1000) / 10 : null;

      const overallPassRate = $('#overallPassRate');
      const overallPassNote = $('#overallPassNote');
      const overallRing = $('#overallRing');
      if (overallPassRate) overallPassRate.innerHTML = `${rate === null ? '—' : escapeHtml(rate)}<span>%</span>`;
      if (overallPassNote) overallPassNote.textContent = `จากผลตรวจทั้งหมด ${total} รายการ`;
      if (overallRing) overallRing.textContent = rate === null ? '—' : `${rate}%`;

      buildSummaryTable();
    } catch (error) {
      if (error?.name === 'AbortError') return;
      toast(error.message || 'โหลดข้อมูลสรุป QC ไม่สำเร็จ', true);
    }
  }

  function buildSummaryTable() {
    const columns = [
      {
        title: 'ABL90 parameter',
        field: 'test',
        minWidth: 135,
        formatter: (cell) => {
          const val = cell.getValue() || '';
          return `<b title="Source: ${escapeHtml(val)}">${escapeHtml(abl90Label(val))}</b><br><small class="text-muted">${escapeHtml(val)}</small>`;
        }
      },
      { title: 'Group', field: 'parameterGroup', minWidth: 110 },
      {
        title: 'Level',
        field: 'level',
        hozAlign: 'center',
        minWidth: 68,
        formatter: (cell) => levelChipHtml(cell.getValue())
      },
      { title: 'Lot', field: 'lotNumber', minWidth: 100 },
      { title: 'N', field: 'total', hozAlign: 'right', minWidth: 56 },
      {
        title: 'Pass',
        field: 'pass',
        hozAlign: 'right',
        minWidth: 72,
        formatter: (cell) => `<span class="status-pass status-badge">${escapeHtml(cell.getValue() ?? 0)}</span>`
      },
      {
        title: 'Review',
        field: 'review',
        hozAlign: 'right',
        minWidth: 78,
        formatter: (cell) => (cell.getValue() ? `<span class="status-review status-badge">${escapeHtml(cell.getValue())}</span>` : '—')
      },
      {
        title: 'Out',
        field: 'out',
        hozAlign: 'right',
        minWidth: 68,
        formatter: (cell) => (cell.getValue() ? `<span class="status-out status-badge">${escapeHtml(cell.getValue())}</span>` : '—')
      },
      {
        title: 'Pass rate',
        field: 'passRate',
        hozAlign: 'right',
        minWidth: 88,
        formatter: (cell) => (cell.getValue() === null || cell.getValue() === undefined ? '—' : `${escapeHtml(cell.getValue())}%`)
      },
      { title: 'Quoted mean', hozAlign: 'right', minWidth: 105, formatter: (cell) => escapeHtml(fmt(cell.getData().quoted?.mean, cell.getData().decimals ?? 2)) },
      { title: 'Quoted SD', hozAlign: 'right', minWidth: 92, formatter: (cell) => escapeHtml(fmt(cell.getData().quoted?.sd, (cell.getData().decimals ?? 2) + 1)) },
      { title: 'Quoted CV', hozAlign: 'right', minWidth: 92, formatter: (cell) => escapeHtml(fmt(cell.getData().quoted?.cv, 2)) },
      { title: 'Calc mean', hozAlign: 'right', minWidth: 96, formatter: (cell) => escapeHtml(fmt(cell.getData().calculated?.mean, cell.getData().decimals ?? 2)) },
      { title: 'Calc SD', hozAlign: 'right', minWidth: 84, formatter: (cell) => escapeHtml(fmt(cell.getData().calculated?.sd, (cell.getData().decimals ?? 2) + 1)) },
      { title: 'Calc CV', hozAlign: 'right', minWidth: 84, formatter: (cell) => escapeHtml(fmt(cell.getData().calculated?.cv, 2)) },
      { title: 'Bias %', hozAlign: 'right', minWidth: 78, formatter: (cell) => escapeHtml(fmt(cell.getData().bias, 2)) },
      {
        title: 'TEa',
        hozAlign: 'right',
        minWidth: 72,
        formatter: (cell) => {
          const tea = cell.getData().tea;
          return tea ? escapeHtml(`${tea.value}${tea.unit === 'pct' ? '%' : ''}`) : '—';
        }
      },
      { title: 'Sigma', hozAlign: 'right', minWidth: 76, formatter: (cell) => escapeHtml(fmt(cell.getData().sigma, 2)) },
      {
        title: 'ช่วงวันที่',
        minWidth: 195,
        formatter: (cell) => {
          const span = cell.getData().dateSpan;
          return span && span.from ? escapeHtml(`${span.from} → ${span.to || ''}`) : '—';
        }
      }
    ];
    if (!summaryTable) {
      summaryTable = new Tabulator('#summaryTable', {
        layout: 'fitDataStretch',
        height: '420px',
        placeholder: 'ไม่พบข้อมูลสรุปในช่วงเวลาหรือเงื่อนไขที่เลือก',
        data: summaryData,
        columns
      });
    } else {
      summaryTable.replaceData(summaryData);
    }
  }

  // ---------- QC Detail modal + Levey-Jennings ----------
  const qcDetailModal = $('#qcDetailModal');

  async function openQcDetail(row) {
    if (!row) return;
    detailAbort?.abort();
    const controller = new AbortController();
    detailAbort = controller;

    lastFocusedDetailTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const params = new URLSearchParams({
      instrument: row.instrumentCode || row.deviceId || '',
      test: row.test || '',
      lot: row.controlLot || row.lotNumber || '',
      level: row.level ?? '',
      from: $('#filterFrom')?.value || '',
      to: $('#filterTo')?.value || ''
    });

    try {
      const result = await api(`/api/qc/detail?${params}`, { signal: controller.signal });
      if (detailAbort !== controller) return;
      currentDetail = result.data;
      currentCompareLevels = null;
      detailChartMode = 'single';
      document.querySelectorAll('[data-detail-chart]').forEach((b) => {
        b.classList.toggle('active', b.dataset.detailChart === 'single');
      });
      $('#detailYoudenPair')?.classList.add('hidden');
      $('#detailCompareTable')?.classList.add('hidden');
      renderDetail(result.data);
      qcDetailModal?.classList.remove('hidden');
      syncBodyScroll();
      $('#closeQcDetail')?.focus();
    } catch (error) {
      if (error?.name === 'AbortError') return;
      toast(error.message || 'ไม่สามารถโหลดรายละเอียดผล QC ได้', true);
    }
  }

  function closeQcDetail() {
    detailAbort?.abort();
    compareAbort?.abort();
    qcDetailModal?.classList.add('hidden');
    currentDetail = null;
    currentCompareLevels = null;
    syncBodyScroll();
    if (lastFocusedDetailTrigger && document.contains(lastFocusedDetailTrigger)) {
      lastFocusedDetailTrigger.focus();
    }
    lastFocusedDetailTrigger = null;
  }

  async function setDetailChartMode(mode) {
    if (!currentDetail) return;
    detailChartMode = mode === 'multi' || mode === 'youden' ? mode : 'single';
    document.querySelectorAll('[data-detail-chart]').forEach((b) => {
      b.classList.toggle('active', b.dataset.detailChart === detailChartMode);
    });
    const subEl = $('#ljChartSub');
    const compareEl = $('#detailCompareTable');
    const youdenSel = $('#detailYoudenPair');
    youdenSel?.classList.toggle('hidden', detailChartMode !== 'youden');

    if (detailChartMode === 'single') {
      if (subEl) subEl.textContent = 'ค่าเป้าหมาย (Quoted) ±1/2/3 SD — ประเมินตามแนว CLSI C24 / Westgard';
      compareEl?.classList.add('hidden');
      renderLeveyJennings(currentDetail);
      return;
    }

    if (subEl) {
      subEl.textContent = detailChartMode === 'youden'
        ? 'Youden Plot เปรียบเทียบ Bias ระหว่าง 2 Level พร้อมกัน (Z-Score / SDI · CLSI / CAP)'
        : 'เปรียบเทียบ Level 1 / 2 / 3 บนกราฟเดียวกัน (Z-Score / SDI · CLSI C24)';
    }
    const renderCompare = (cmpData) => {
      if (detailChartMode === 'youden') renderYoudenDetailChart(cmpData);
      else renderMultiLevelDetailChart(cmpData);
    };
    if (currentCompareLevels) {
      renderCompare(currentCompareLevels);
      return;
    }
    compareAbort?.abort();
    const controller = new AbortController();
    compareAbort = controller;
    const svg = $('#ljChart');
    if (svg) svg.innerHTML = '<text x="380" y="150" text-anchor="middle" fill="#748398">กำลังโหลดข้อมูลเปรียบเทียบ Level 1 / 2 / 3...</text>';
    try {
      const params = new URLSearchParams({
        instrument: currentDetail.instrument?.code || '',
        test: currentDetail.analyte?.code || '',
        from: $('#filterFrom')?.value || '',
        to: $('#filterTo')?.value || ''
      });
      const res = await api(`/api/qc/compare-levels?${params}`, { signal: controller.signal });
      if (compareAbort !== controller) return;
      currentCompareLevels = res.data;
      renderCompare(currentCompareLevels);
    } catch (error) {
      if (error?.name === 'AbortError') return;
      toast(error.message || 'โหลดข้อมูลเปรียบเทียบ Level 1–3 ไม่สำเร็จ', true);
    }
  }

  function renderYoudenDetailChart(data) {
    const svg = $('#ljChart');
    const legend = $('#ljLegend');
    const ruleBar = $('#ljRuleBar');
    const compareEl = $('#detailCompareTable');
    if (!svg || !data) return;

    const decimals = Number(data.analyte?.decimals ?? 2);
    const unit = data.analyte?.uom ? ` ${data.analyte.uom}` : '';
    const [lx, ly] = String(detailYoudenPair || '1-2').split('-').map(Number);

    const items = [];
    (data.levels || []).forEach((l) => {
      (l.series || []).forEach((pt) => {
        if (pt.z === null || pt.z === undefined || !Number.isFinite(Number(pt.z))) return;
        items.push({
          level: l.level,
          z: Number(pt.z),
          value: pt.value,
          displayVal: `${pt.resultText || fmt(pt.value, decimals)}${unit}`.trim(),
          test: data.analyte?.code || '',
          instrument: data.instrument?.code || '',
          sampleDate: pt.sampleDate
        });
      });
    });

    const pairs = pairYoudenPoints(items, lx, ly);
    const crossAlerts = data.crossLevelAlerts || [];
    if (ruleBar) {
      const alertChips = crossAlerts.length
        ? crossAlerts.map((a) => `<span class="rule-flag rule-flag-reject" title="${escapeHtml(`${a.runTime} · ${a.errorType}`)}">${escapeHtml(a.code)} (L${a.levels.join('/L')})</span>`).join(' ')
        : '<span class="rule-flag rule-flag-ok">Cross-Level Westgard: ผ่านเกณฑ์</span>';
      ruleBar.innerHTML = `${alertChips} <span class="rule-flag">คู่ข้อมูล: ${pairs.length} runs (L${lx} vs L${ly})</span>`;
    }
    compareEl?.classList.add('hidden');
    renderYoudenPlotSvg(svg, legend, pairs, {
      levelX: lx,
      levelY: ly,
      title: `Youden Plot — ${abl90Label(data.analyte?.code)} (Level ${lx} vs Level ${ly})`,
      showLines: detailLjShowLines,
      width: 760,
      height: 340
    });
  }

  function renderMultiLevelDetailChart(data) {
    const svg = $('#ljChart');
    const legend = $('#ljLegend');
    const ruleBar = $('#ljRuleBar');
    const compareEl = $('#detailCompareTable');
    if (!svg || !data) return;

    const decimals = Number(data.analyte?.decimals ?? 2);
    const unit = data.analyte?.uom ? ` ${data.analyte.uom}` : '';
    const levels = data.levels || [];

    // รวมจุดทั้งหมดที่มีค่า Z เรียงตามเวลา
    const allPts = [];
    levels.forEach((lvlObj) => {
      (lvlObj.series || []).forEach((pt) => {
        if (pt.z === null || pt.z === undefined || !Number.isFinite(Number(pt.z))) return;
        allPts.push({ ...pt, z: Number(pt.z), level: lvlObj.level });
      });
    });
    allPts.sort((a, b) => String(a.sampleDate || '').localeCompare(String(b.sampleDate || '')) || Number(a.id) - Number(b.id));

    if (ruleBar) {
      const activeLevels = levels.filter((l) => l.series && l.series.length > 0);
      const levelChips = activeLevels.map((l) => {
        const cls = l.out ? 'rule-flag-reject' : l.review ? 'rule-flag-warn' : 'rule-flag-ok';
        const sdi = l.meanZ !== null && l.meanZ !== undefined ? ` · SDI ${l.meanZ >= 0 ? '+' : ''}${fmt(l.meanZ, 2)}` : '';
        return `<span class="rule-flag ${cls}">L${l.level}: N=${l.calculated?.n ?? 0}${sdi}</span>`;
      }).join(' ');
      const xlAlerts = data.crossLevelAlerts || [];
      const xlHtml = xlAlerts.length
        ? xlAlerts.map((a) => `<span class="rule-flag rule-flag-reject" title="${escapeHtml(`${a.runTime} · ${a.errorType}`)}">XL: ${escapeHtml(a.code)} (L${a.levels.join('/L')})</span>`).join(' ')
        : '<span class="rule-flag rule-flag-ok">Cross-Level Westgard: OK</span>';
      ruleBar.innerHTML = `${levelChips} ${xlHtml}`;
    }

    if (compareEl) {
      compareEl.classList.remove('hidden');
      compareEl.innerHTML = `<table class="level-compare-table">
        <thead>
          <tr>
            <th>QC Level</th>
            <th class="num">N</th>
            <th class="num">Quoted Mean ± SD</th>
            <th class="num">Calc Mean ± SD</th>
            <th class="num">CV %</th>
            <th class="num">Mean SDI (Z)</th>
            <th class="num">Bias %</th>
            <th class="num">Sigma</th>
            <th class="num">Pass Rate</th>
          </tr>
        </thead>
        <tbody>
          ${levels.map((l) => {
            if (!l.series?.length) {
              return `<tr class="is-empty">
                <td><span class="level-chip level-${l.level}">L${l.level}</span> <span class="lvl-sub">${escapeHtml(l.label.replace(/^Level \d /, ''))}</span></td>
                <td class="num">0</td><td class="num">—</td><td class="num">—</td><td class="num">—</td><td class="num">—</td><td class="num">—</td><td class="num">—</td><td class="num">—</td>
              </tr>`;
            }
            const qText = l.quoted ? `${fmt(l.quoted.mean, decimals)} ± ${fmt(l.quoted.sd, decimals + 1)}` : '—';
            const cText = l.calculated?.mean !== null && l.calculated?.mean !== undefined
              ? `${fmt(l.calculated.mean, decimals)}${l.calculated.sd !== null ? ` ± ${fmt(l.calculated.sd, decimals + 1)}` : ''}`
              : '—';
            const zText = l.meanZ !== null && l.meanZ !== undefined ? `${l.meanZ >= 0 ? '+' : ''}${fmt(l.meanZ, 2)} SD` : '—';
            return `<tr>
              <td><span class="level-chip level-${l.level}">L${l.level}</span> <span class="lvl-sub">${escapeHtml(l.label.replace(/^Level \d /, ''))}</span></td>
              <td class="num"><b>${escapeHtml(l.calculated?.n ?? 0)}</b></td>
              <td class="num">${escapeHtml(qText)}</td>
              <td class="num"><b>${escapeHtml(cText)}</b></td>
              <td class="num">${escapeHtml(l.calculated?.cv !== null && l.calculated?.cv !== undefined ? `${fmt(l.calculated.cv, 2)}%` : '—')}</td>
              <td class="num"><b>${escapeHtml(zText)}</b></td>
              <td class="num">${escapeHtml(l.bias !== null && l.bias !== undefined ? `${fmt(l.bias, 2)}%` : '—')}</td>
              <td class="num">${escapeHtml(fmt(l.sigma, 2))}</td>
              <td class="num"><b>${escapeHtml(l.passRate !== null && l.passRate !== undefined ? `${l.passRate}%` : '—')}</b></td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>`;
    }

    if (!allPts.length) {
      svg.innerHTML = '<text x="380" y="150" text-anchor="middle" fill="#748398">ยังไม่มีค่าเป้าหมาย (Quoted/Ref range) สำหรับคำนวณ Z-Score ของ Level 1–3</text>';
      return;
    }

    svg.setAttribute('viewBox', '0 0 760 300');
    const width = 760; const height = 300; const left = 64; const right = 50; const top = 22; const bottom = 58;
    const plotW = width - left - right; const plotH = height - top - bottom;
    const maxAbsZ = Math.max(...allPts.map((p) => Math.abs(p.z)), 0);
    const spanZ = Math.max(3.6, Math.min(5.2, maxAbsZ * 1.15));
    const clampZ = (z) => Math.max(-spanZ + 0.08, Math.min(spanZ - 0.08, z));
    const xOf = (idx) => left + (allPts.length <= 1 ? plotW / 2 : (idx / (allPts.length - 1)) * plotW);
    const yOf = (z) => top + ((spanZ - clampZ(z)) / (2 * spanZ)) * plotH;
    const hLine = (z, color, dash = '', sw = 1) =>
      `<line x1="${left}" y1="${yOf(z)}" x2="${width - right}" y2="${yOf(z)}" stroke="${color}" stroke-width="${sw}" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`;

    const bands = `
      <rect x="${left}" y="${top}" width="${plotW}" height="${Math.max(0, yOf(3) - top)}" fill="#fbeaea"/>
      <rect x="${left}" y="${yOf(3)}" width="${plotW}" height="${Math.max(0, yOf(2) - yOf(3))}" fill="#fdf4e3"/>
      <rect x="${left}" y="${yOf(2)}" width="${plotW}" height="${Math.max(0, yOf(-2) - yOf(2))}" fill="#eaf5ee"/>
      <rect x="${left}" y="${yOf(-2)}" width="${plotW}" height="${Math.max(0, yOf(-3) - yOf(-2))}" fill="#fdf4e3"/>
      <rect x="${left}" y="${yOf(-3)}" width="${plotW}" height="${Math.max(0, top + plotH - yOf(-3))}" fill="#fbeaea"/>`;

    const guides = [
      { z: 3, tag: '+3SD', color: '#d98a8a' },
      { z: 2, tag: '+2SD', color: '#e6b96a' },
      { z: 1, tag: '+1SD', color: '#c9d6e2' },
      { z: 0, tag: 'Mean', color: '#2e7cf6' },
      { z: -1, tag: '−1SD', color: '#c9d6e2' },
      { z: -2, tag: '−2SD', color: '#e6b96a' },
      { z: -3, tag: '−3SD', color: '#d98a8a' }
    ].map((g) => (
      `${hLine(g.z, g.color, g.z === 0 ? '6 4' : '', g.z === 0 || Math.abs(g.z) >= 2 ? 1.3 : 1)}`
      + `<text x="${left - 7}" y="${yOf(g.z) + 3.5}" text-anchor="end" fill="#5d707f" font-size="9.5" font-weight="600">${escapeHtml(g.z === 0 ? '0 SD' : `${g.z > 0 ? '+' : '−'}${Math.abs(g.z)}SD`)}</text>`
      + `<text x="${width - right + 6}" y="${yOf(g.z) + 3.5}" text-anchor="start" fill="${g.color === '#c9d6e2' ? '#9aa6b5' : g.color}" font-size="8.5" font-weight="700">${escapeHtml(g.tag)}</text>`
    )).join('');

    const step = Math.max(1, Math.ceil(allPts.length / 7));
    const xLabels = allPts
      .map((pt, idx) => ({ pt, idx }))
      .filter(({ idx }) => idx % step === 0 || idx === allPts.length - 1)
      .map(({ pt, idx }) => `<text x="${xOf(idx)}" y="${height - 14}" transform="rotate(-40 ${xOf(idx)} ${height - 14})" text-anchor="end" fill="#8493a5" font-size="9.5">${escapeHtml(String(pt.sampleDate || '').slice(5, 16))}</text>`)
      .join('');

    let linesHtml = '';
    let dotsHtml = '';
    [1, 2, 3].forEach((lvl) => {
      const color = levelColor(lvl);
      const pts = allPts.map((pt, idx) => ({ pt, idx })).filter(({ pt }) => pt.level === lvl);
      if (!pts.length) return;
      if (detailLjShowLines && pts.length > 1) {
        linesHtml += `<polyline points="${pts.map(({ pt, idx }) => `${xOf(idx)},${yOf(pt.z)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="1.9" opacity="0.82"/>`;
      }
      pts.forEach(({ pt, idx }) => {
        const cx = xOf(idx);
        const cy = yOf(pt.z);
        const isOut = pt.reject || pt.interpretation === 'Out' || Math.abs(pt.z) > 3;
        const isWarn = !isOut && (pt.warning || pt.interpretation === 'Review' || Math.abs(pt.z) > 2);
        const r = isOut ? 5.2 : 4.2;
        const halo = isOut
          ? `<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${(r + 3.2).toFixed(1)}" fill="none" stroke="#d64545" stroke-width="1.6"/>`
          : isWarn
            ? `<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${(r + 2.8).toFixed(1)}" fill="none" stroke="#e8a13c" stroke-width="1.4"/>`
            : '';
        const stroke = isOut ? 'stroke="#8f2020" stroke-width="1.4"' : 'stroke="#ffffff" stroke-width="1.1"';
        const tip = escapeHtml(
          `${pt.sampleDate || '—'}\n${abl90Label(data.analyte?.code)} · ${levelFullLabel(lvl)}\nค่า: ${pt.resultText || fmt(pt.value, decimals)}${unit}\nZ (SDI) = ${pt.z >= 0 ? '+' : ''}${fmt(pt.z, 2)} SD\nสถานะ: ${pt.interpretation || '—'}${pt.flags?.length ? ` (${pt.flags.join(', ')})` : ''}`
        );
        dotsHtml += halo + svgLevelMarker(lvl, cx, cy, r, color, stroke, tip);
      });
    });

    const lotMarkers = buildLotChangeMarkers(allPts, xOf, top, plotH, (pt) => pt.lotNumber || '');
    if (legend) {
      legend.innerHTML = `
        <span><i class="lvl-shape shape-circle" style="--lvl-color:#1d63dc"></i>Level 1 (Low)</span>
        <span><i class="lvl-shape shape-square" style="--lvl-color:#059669"></i>Level 2 (Normal)</span>
        <span><i class="lvl-shape shape-triangle" style="--lvl-color:#7c3aed"></i>Level 3 (High)</span>
        <span><i class="sw-ring sw-ring-warn"></i>Warning (2–3SD)</span>
        <span><i class="sw-ring sw-ring-out"></i>Out (&gt;3SD)</span>
        <span><i class="sw-line" style="background:#2e7cf6"></i>Mean (0 SD)</span>
        ${lotMarkers.count > 0 ? '<span><i class="sw-lot-line"></i>เปลี่ยน Lot น้ำยา</span>' : ''}`;
    }

    const titleTxt = `${abl90Label(data.analyte?.code)} — Multi-Level Comparison (Level 1 / 2 / 3 · Z-Score / SDI)`;
    svg.innerHTML = `${bands}<rect x="${left}" y="${top}" width="${plotW}" height="${plotH}" fill="none" stroke="#8fa0b2" stroke-width="1"/>${guides}${lotMarkers.html}<text x="${left}" y="${top - 7}" fill="#334a62" font-size="10" font-weight="700">${escapeHtml(titleTxt)}</text>${linesHtml}${dotsHtml}${xLabels}`;
  }

  qcDetailModal?.addEventListener('keydown', (event) => {
    if (qcDetailModal.classList.contains('hidden') || event.key !== 'Tab') return;
    const focusable = getFocusable(qcDetailModal);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  function renderDetail(detail) {
    const { instrument, analyte, lot, level, quoted, calculated, bias, sigma, tea, rules, limits, series = [] } = detail;
    const decimals = Number(analyte?.decimals ?? 2);
    const titleEl = $('#qcDetailTitle');
    if (titleEl) titleEl.textContent = `ABL90 : ${abl90Label(analyte?.code)} — Level ${level ?? '—'}`;

    const ruleList = Object.entries(rules || {})
      .filter(([, on]) => on)
      .map(([key]) => key.replace(/^r/, ''))
      .join(', ');

    const summaryEl = $('#qcDetailSummary');
    if (summaryEl) {
      summaryEl.innerHTML = `
        <div class="detail-summary-card"><h3>Instrument &amp; location</h3>
          <div class="detail-field"><b>Instrument ID</b><span>${escapeHtml(instrument?.code || '—')}</span></div>
          <div class="detail-field"><b>Device</b><span>${escapeHtml(instrument?.deviceType || '—')}</span></div>
          <div class="detail-field"><b>Facility / location</b><span>${escapeHtml(instrument?.facility || '—')}</span></div>
          <div class="detail-field"><b>QC name / lot</b><span>${escapeHtml(lot?.qcName || '—')} (${escapeHtml(lot?.lotNumber || '—')})</span></div>
          <div class="detail-field"><b>Level</b><span>${escapeHtml(level ?? '—')}</span></div>
          <div class="detail-field"><b>Lot expiry</b><span>${escapeHtml(lot?.expiryDate || '—')}</span></div></div>
        <div class="detail-summary-card"><h3>QC criteria</h3>
          <div class="detail-field"><b>Westgard rules</b><span>${escapeHtml(ruleList || '—')}</span></div>
          <div class="detail-field"><b>TEa (${escapeHtml(tea?.mode || '—')})</b><span>${tea ? escapeHtml(`${tea.value}${tea.unit === 'pct' ? '%' : ` ${analyte?.uom || ''}`}`) : '—'}</span></div>
          <div class="detail-field"><b>TEa note</b><span>${escapeHtml(tea?.note || '—')}</span></div>
          <div class="detail-field"><b>Control limits (±2SD)</b><span>${limits ? escapeHtml(`${limits.sd2[0]} – ${limits.sd2[1]}`) : '—'}</span></div>
          <div class="detail-field"><b>หน่วย (UOM)</b><span>${escapeHtml(analyte?.uom || '—')}</span></div>
          <div class="detail-field"><b>Reference range</b><span>${escapeHtml(analyte?.referenceRange || '—')}</span></div></div>
        <div class="detail-summary-card detail-summary-card-wide"><h3>Quoted vs Calculated</h3>
          <div class="detail-measurements detail-measurements-4col">
            <div class="detail-field"><b>Quoted mean</b><span>${escapeHtml(fmt(quoted?.mean, decimals))}</span></div>
            <div class="detail-field"><b>Quoted SD</b><span>${escapeHtml(fmt(quoted?.sd, decimals + 1))}</span></div>
            <div class="detail-field"><b>Quoted CV %</b><span>${escapeHtml(fmt(quoted?.cv, 2))}</span></div>
            <div class="detail-field"><b>Calculated mean (N=${escapeHtml(calculated?.n ?? 0)})</b><span class="detail-value-emphasis">${escapeHtml(fmt(calculated?.mean, decimals))}</span></div>
            <div class="detail-field"><b>Calculated SD</b><span>${escapeHtml(fmt(calculated?.sd, decimals + 1))}</span></div>
            <div class="detail-field"><b>Calculated CV %</b><span>${escapeHtml(fmt(calculated?.cv, 2))}</span></div>
            <div class="detail-field"><b>Bias %</b><span>${escapeHtml(fmt(bias, 2))}</span></div>
            <div class="detail-field"><b>Sigma metric</b><span>${escapeHtml(fmt(sigma, 2))}</span></div></div></div>`;
    }

    const tbody = $('#qcDetailRows');
    if (tbody) {
      const disabledAttr = canWrite ? '' : 'disabled title="บัญชี Viewer ดูได้อย่างเดียว"';
      tbody.innerHTML = series.length
        ? series.slice().reverse().map((point) => {
            const flags = point.flags || [];
            const rejectFlags = flags.some((f) => f !== '1-2s');
            const badgeCls = point.interpretation === 'Pass' ? 'status-pass' : point.interpretation === 'Out' ? 'status-out' : 'status-review';
            return `<tr data-row-id="${escapeHtml(point.id)}">
              <td>${escapeHtml(point.sampleDate || '—')}</td>
              <td><b>${escapeHtml(point.resultText || fmt(point.value, decimals))}</b></td>
              <td>${escapeHtml(point.referenceRange || analyte?.referenceRange || '—')}</td>
              <td>${escapeHtml(fmt(point.z, 2))}</td>
              <td>${flags.length ? flags.map((f) => `<span class="rule-flag ${rejectFlags ? 'rule-flag-reject' : 'rule-flag-warn'}">${escapeHtml(f)}</span>`).join(' ') : '—'}</td>
              <td><span class="status-badge ${badgeCls}" data-status-badge="${escapeHtml(point.id)}">${escapeHtml(point.interpretation || '—')}</span></td>
              <td>${escapeHtml(point.operatorId || '—')}</td>
              <td><select class="review-select" data-id="${escapeHtml(point.id)}" aria-label="Accept or reject result" ${disabledAttr}>
                <option value="">—</option>
                <option value="accepted" ${point.evalStatus === 'accepted' ? 'selected' : ''}>accept</option>
                <option value="rejected" ${point.evalStatus === 'rejected' ? 'selected' : ''}>reject</option>
              </select></td>
              <td><input class="review-comment" data-id="${escapeHtml(point.id)}" value="${escapeHtml(point.comment || '')}" placeholder="comment" aria-label="Review comment" ${disabledAttr} /></td>
            </tr>`;
          }).join('')
        : '<tr><td colspan="9" class="text-muted">ไม่พบข้อมูลรายการผลตรวจ</td></tr>';

      if (canWrite) {
        tbody.querySelectorAll('.review-select, .review-comment').forEach((input) => {
          input.addEventListener('change', async () => {
            const id = input.dataset.id;
            const select = tbody.querySelector(`.review-select[data-id="${CSS.escape(id)}"]`);
            const commentInput = tbody.querySelector(`.review-comment[data-id="${CSS.escape(id)}"]`);
            if (!select) return;
            if (!select.value) {
              if (input.classList.contains('review-comment') && commentInput?.value.trim()) {
                toast('กรุณาเลือก accept หรือ reject ก่อนบันทึกหมายเหตุ', true);
              }
              return;
            }
            await saveReview(id, select.value, commentInput?.value ?? '', select, commentInput);
          });
        });
      }
    }

    const countEl = $('#qcDetailCount');
    if (countEl) countEl.textContent = `${series.length} ${series.length === 1 ? 'entry' : 'entries'} · ABL90 report convention`;

    renderLeveyJennings(detail);
  }

  async function saveReview(id, evalStatus, comment, selectEl, commentEl) {
    const point = currentDetail?.series?.find((s) => String(s.id) === String(id));
    const prevStatus = point?.evalStatus || '';
    const prevComment = point?.comment || '';

    if (selectEl) selectEl.disabled = true;
    if (commentEl) commentEl.disabled = true;

    try {
      await api('/api/qc/review', { method: 'POST', body: { id: Number(id), evalStatus, comment } });
      toast('บันทึกผลการตรวจสอบแล้ว');
      const nextInterpretation = evalStatus === 'accepted' ? 'Pass' : 'Out';
      if (point) {
        point.evalStatus = evalStatus;
        point.comment = comment;
        point.interpretation = nextInterpretation;
      }
      const badge = document.querySelector(`[data-status-badge="${CSS.escape(String(id))}"]`);
      if (badge) {
        badge.textContent = nextInterpretation;
        badge.className = `status-badge ${nextInterpretation === 'Pass' ? 'status-pass' : 'status-out'}`;
      }
      if (currentDetail) renderLeveyJennings(currentDetail);
      loadResults();
    } catch (error) {
      toast(error.message || 'บันทึกผลการตรวจสอบไม่สำเร็จ', true);
      if (selectEl) selectEl.value = prevStatus === 'accepted' || prevStatus === 'rejected' ? prevStatus : '';
      if (commentEl) commentEl.value = prevComment;
    } finally {
      if (selectEl && document.contains(selectEl)) selectEl.disabled = false;
      if (commentEl && document.contains(commentEl)) commentEl.disabled = false;
    }
  }

  /** Levey-Jennings ตามแนว CLSI C24/Westgard:
   *  พื้นโซน SD (เขียว ±2SD / เหลือง 2-3SD / แดง เกิน 3SD), เส้น mean ±1/2/3 SD,
   *  label วันที่แบบเว้นระยะไม่ซ้อน, ป้าย rule เฉพาะจุดแรกของแต่ละ cluster, legend และสรุป rule */
  function renderLeveyJennings(detail) {
    const svg = $('#ljChart');
    const legend = $('#ljLegend');
    const ruleBar = $('#ljRuleBar');
    if (!svg) return;

    const series = detail.series || [];
    const decimals = Number(detail.analyte?.decimals ?? 2);
    const unit = detail.analyte?.uom ? ` ${detail.analyte.uom}` : '';

    // สรุป rule ที่ผิดในหน้าต่างนี้ (แสดงเป็น chip บนกราฟ)
    const flagCounts = {};
    series.forEach((p) => (p.flags || []).filter((f) => f !== '1-2s').forEach((f) => { flagCounts[f] = (flagCounts[f] || 0) + 1; }));
    const warnCount = series.filter((p) => !p.reject && p.warning).length;
    const chip = (cls, text) => `<span class="rule-flag ${cls}">${escapeHtml(text)}</span>`;
    if (ruleBar) {
      ruleBar.innerHTML = Object.keys(flagCounts).length || warnCount
        ? Object.entries(flagCounts).map(([rule, count]) => chip('rule-flag-reject', `${rule} ×${count}`)).join(' ')
          + (warnCount ? ` ${chip('rule-flag-warn', `1-2s warning ×${warnCount}`)}` : '')
        : chip('rule-flag-ok', 'ทุกจุดอยู่ในเกณฑ์ (in control)');
    }

    if (legend) {
      legend.innerHTML = `
        <span><i class="sw-dot" style="background:#2b4a68"></i>ค่าปกติ (in control)</span>
        <span><i class="sw-dot" style="background:#e8a13c"></i>Warning 1-2s</span>
        <span><i class="sw-dot" style="background:#d64545"></i>Out of control (reject)</span>
        <span><i class="sw-line" style="background:#2e7cf6"></i>Quoted mean</span>
        <span><i class="sw-line" style="background:#e6b96a"></i>±2SD (warning limit)</span>
        <span><i class="sw-line" style="background:#d98a8a"></i>±3SD (action limit)</span>`;
    }

    const numericPoints = series
      .map((point, index) => ({ point, index, num: point.value === null || point.value === undefined || point.value === '' ? NaN : Number(point.value) }))
      .filter(({ num }) => Number.isFinite(num));

    if (!numericPoints.length) {
      svg.innerHTML = '<text x="380" y="150" text-anchor="middle" fill="#748398">ไม่พบข้อมูลตัวเลขสำหรับกราฟ</text>';
      return;
    }

    const mean = Number(detail.limits?.mean ?? detail.calculated?.mean);
    const sd = Number(detail.quoted?.sd);
    if (!Number.isFinite(mean) || !Number.isFinite(sd) || sd <= 0) {
      svg.innerHTML = '<text x="380" y="150" text-anchor="middle" fill="#748398">ยังไม่มีค่าเป้าหมาย (Quoted mean/SD) สำหรับ lot/level นี้ — เพิ่มค่าเป้าหมายในหน้าน้ำยาควบคุม</text>';
      return;
    }

    svg.setAttribute('viewBox', '0 0 760 300');
    const width = 760; const height = 300; const left = 64; const right = 20; const top = 18; const bottom = 58;
    const dataSpread = Math.max(...numericPoints.map(({ num }) => Math.abs(num - mean)), 0);
    const span = Math.max(sd * 3.6, dataSpread * 1.15);
    const min = mean - span; const max = mean + span;
    const plotW = width - left - right; const plotH = height - top - bottom;
    const x = (index) => left + (series.length <= 1 ? plotW / 2 : (index / (series.length - 1)) * plotW);
    const y = (value) => top + ((max - value) / (max - min)) * plotH;
    const line = (value, color, dash = '', strokeWidth = 1) =>
      `<line x1="${left}" y1="${y(value)}" x2="${width - right}" y2="${y(value)}" stroke="${color}" stroke-width="${strokeWidth}" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`;

    // โซนพื้นหลังตาม SD (มาตรฐาน LJ แบบ commercial QC software)
    const bands = `
      <rect x="${left}" y="${top}" width="${plotW}" height="${Math.max(0, y(mean + 3 * sd) - top)}" fill="#fbeaea"/>
      <rect x="${left}" y="${y(mean + 3 * sd)}" width="${plotW}" height="${Math.max(0, y(mean + 2 * sd) - y(mean + 3 * sd))}" fill="#fdf4e3"/>
      <rect x="${left}" y="${y(mean + 2 * sd)}" width="${plotW}" height="${Math.max(0, y(mean - 2 * sd) - y(mean + 2 * sd))}" fill="#eaf5ee"/>
      <rect x="${left}" y="${y(mean - 2 * sd)}" width="${plotW}" height="${Math.max(0, y(mean - 3 * sd) - y(mean - 2 * sd))}" fill="#fdf4e3"/>
      <rect x="${left}" y="${y(mean - 3 * sd)}" width="${plotW}" height="${Math.max(0, top + plotH - y(mean - 3 * sd))}" fill="#fbeaea"/>`;

    const guides = [
      { value: mean + 3 * sd, tag: '+3SD', color: '#d98a8a' },
      { value: mean + 2 * sd, tag: '+2SD', color: '#e6b96a' },
      { value: mean + sd, tag: '+1SD', color: '#c9d6e2' },
      { value: mean, tag: 'mean', color: '#2e7cf6' },
      { value: mean - sd, tag: '−1SD', color: '#c9d6e2' },
      { value: mean - 2 * sd, tag: '−2SD', color: '#e6b96a' },
      { value: mean - 3 * sd, tag: '−3SD', color: '#d98a8a' }
    ].map((g) => (
      `${line(g.value, g.color, g.tag === 'mean' ? '6 4' : '', g.tag === 'mean' || g.tag.endsWith('2SD') || g.tag.endsWith('3SD') ? 1.3 : 1)}`
      + `<text x="${left - 7}" y="${y(g.value) + 3.5}" text-anchor="end" fill="#5d707f" font-size="9.5" font-weight="600">${escapeHtml(fmt(g.value, decimals))}</text>`
      + `<text x="${width - right - 5}" y="${y(g.value) - 3}" text-anchor="end" fill="${g.color === '#c9d6e2' ? '#9aa6b5' : g.color}" font-size="8.5" font-weight="700">${escapeHtml(g.tag)}</text>`
    )).join('');

    // ป้ายวันที่: เว้นระยะทุก step จุด ไม่ให้ซ้อนกัน
    const step = Math.max(1, Math.ceil(series.length / 7));
    const labels = series
      .map((point, index) => ({ point, index }))
      .filter(({ index }) => index % step === 0)
      .map(({ point, index }) => {
        const labelText = escapeHtml(String(point.sampleDate || '').slice(5, 16));
        return `<text x="${x(index)}" y="${height - 14}" transform="rotate(-42 ${x(index)} ${height - 14})" text-anchor="end" fill="#8493a5" font-size="9.5">${labelText}</text>`;
      }).join('');

    const points = numericPoints.map(({ index, num }) => `${x(index)},${y(num)}`).join(' ');
    const dots = numericPoints.map(({ point, index, num }) => {
      const flags = point.flags || [];
      const reject = point.reject || point.interpretation === 'Out';
      const warning = !reject && (point.warning || point.interpretation === 'Review');
      const color = reject ? '#d64545' : warning ? '#e8a13c' : '#2b4a68';
      const statusText = point.evalStatus === 'accepted' ? 'accepted โดยผู้ตรวจ' : point.evalStatus === 'rejected' ? 'rejected' : 'pending';
      const flagText = flags.length ? `, rules: ${flags.join(', ')}` : ', in control';
      const tooltip = escapeHtml(
        `${point.sampleDate || '—'}\nค่า: ${fmt(num, decimals)}${unit}\nZ = ${fmt(point.z, 2)} (SD)${flagText}\nสถานะ: ${point.interpretation || '—'} (${statusText})`
      );
      return `<circle cx="${x(index)}" cy="${y(num)}" r="${reject ? 5 : 4}" fill="${color}" ${reject ? 'stroke="#8f2020" stroke-width="1.6"' : warning ? 'stroke="#b57a17" stroke-width="1.2"' : ''}><title>${tooltip}</title></circle>`;
    }).join('');

    // ป้าย rule เฉพาะ "จุดแรกของแต่ละ cluster" สลับระดับความสูงกันซ้อน
    let labelsHtml = '';
    let prevReject = false; let prevKey = ''; let alt = 0;
    numericPoints.forEach(({ point, index, num }) => {
      const rejectRules = (point.flags || []).filter((f) => f !== '1-2s');
      if (!point.reject || !rejectRules.length) { prevReject = false; prevKey = ''; return; }
      const key = rejectRules.join('+');
      if (prevReject && key === prevKey) return;
      const offset = alt % 2 === 0 ? 9 : 17; alt++;
      labelsHtml += `<text x="${x(index)}" y="${y(num) - offset}" text-anchor="middle" fill="#b23a3a" font-size="8.5" font-weight="700">${escapeHtml(rejectRules.join(','))}</text>`;
      prevReject = true; prevKey = key;
    });

    const lotMarkers = buildLotChangeMarkers(series, x, top, plotH, (pt) => pt.lotNumber || '');
    if (lotMarkers.count > 0 && legend) {
      legend.innerHTML += '<span><i class="sw-lot-line"></i>เปลี่ยน Lot น้ำยา</span>';
    }
    const unitLabel = `<text x="${left}" y="${top - 6}" fill="#5d707f" font-size="9" font-weight="700">${escapeHtml(detail.analyte?.code || '')}${unit ? escapeHtml(` (${detail.analyte.uom})`) : ''}</text>`;
    const polyHtml = detailLjShowLines && numericPoints.length > 1
      ? `<polyline points="${points}" fill="none" stroke="#2b4a68" stroke-width="1.5" opacity="0.7"/>`
      : '';
    svg.innerHTML = `${bands}<rect x="${left}" y="${top}" width="${plotW}" height="${plotH}" fill="none" stroke="#8fa0b2" stroke-width="1"/>${guides}${lotMarkers.html}${unitLabel}${polyHtml}${dots}${labelsHtml}${labels}`;
  }

  // ---------- exports ----------
  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportTable(rows, headers, valuesOf, filenameBase) {
    if (!rows.length) {
      toast('ไม่มีข้อมูลสำหรับส่งออก', true);
      return;
    }
    const csv = [headers, ...rows.map(valuesOf)]
      .map((line) => line.map((value) => `"${String(value ?? '').replaceAll('"', '""')}"`).join(','))
      .join('\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    triggerDownload(blob, `${filenameBase}.csv`);
  }

  function exportXls(headers, valuesOf, rows, filenameBase) {
    if (!rows.length) {
      toast('ไม่มีข้อมูลสำหรับส่งออก', true);
      return;
    }
    const table = `<table><thead><tr>${headers.map((value) => `<th>${escapeHtml(value)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${valuesOf(row).map((value) => `<td>${escapeHtml(value)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    const blob = new Blob([`<html><head><meta charset="utf-8"></head><body>${table}</body></html>`], { type: 'application/vnd.ms-excel;charset=utf-8' });
    triggerDownload(blob, `${filenameBase}.xls`);
  }

  const resultHeaders = ['Sample date/time', 'Instrument', 'Facility', 'Level', 'Control lot', 'Strip lot', 'ABL90 parameter', 'Source test', 'Result', 'UOM', 'Reference range', 'Z', 'Rule flags', 'Status', 'Device ID'];
  const resultValues = (row) => [row.sampleDate, row.instrumentCode, row.facility, row.level, row.controlLot, row.stripLot, abl90Label(row.test), row.test, displayResult(row), row.uom, row.range, row.zScore, (row.ruleFlags || []).join('|'), row.interpretation, row.deviceId];
  const summaryHeaders = ['ABL90 parameter', 'Source test', 'Group', 'Level', 'Lot', 'N', 'Pass', 'Review', 'Out', 'Pass rate', 'Quoted mean', 'Quoted SD', 'Quoted CV%', 'Calc mean', 'Calc SD', 'Calc CV%', 'Bias%', 'TEa', 'Sigma', 'Date span'];
  const summaryValues = (row) => [
    abl90Label(row.test), row.test, row.parameterGroup, row.level, row.lotNumber, row.total, row.pass, row.review, row.out, row.passRate,
    row.quoted?.mean, row.quoted?.sd, row.quoted?.cv, row.calculated?.mean, row.calculated?.sd, row.calculated?.cv,
    row.bias, row.tea ? `${row.tea.value}${row.tea.unit === 'pct' ? '%' : ''}` : '', row.sigma,
    `${row.dateSpan?.from || ''} → ${row.dateSpan?.to || ''}`
  ];

  // ---------- PDF (print) สำหรับ detail modal ----------
  function printDetail() {
    if (!currentDetail) return;
    const detail = currentDetail;
    const win = window.open('', '_blank', 'width=900,height=650');
    if (!win) {
      toast('กรุณาอนุญาตป๊อปอัป (Pop-up) เพื่อพิมพ์รายงาน PDF', true);
      return;
    }
    const decimals = Number(detail.analyte?.decimals ?? 2);
    const series = detail.series || [];
    const rowsHtml = series.map((point) => (
      `<tr><td>${escapeHtml(point.sampleDate || '—')}</td>`
      + `<td>${escapeHtml(point.resultText || fmt(point.value, decimals))}</td>`
      + `<td>${escapeHtml(fmt(point.z, 2))}</td>`
      + `<td>${escapeHtml((point.flags || []).join(', ') || '—')}</td>`
      + `<td>${escapeHtml(point.interpretation || '—')}</td>`
      + `<td>${escapeHtml(point.operatorId || '')}</td>`
      + `<td>${escapeHtml(point.comment || '')}</td></tr>`
    )).join('');
    const svgHtml = $('#ljChart')?.outerHTML || '';
    const teaText = detail.tea ? `${detail.tea.value}${detail.tea.unit === 'pct' ? '%' : ''}` : '—';
    const hospLine = hospitalInfo.hospitalName ? `<p style="margin:0 0 8px;color:#475569;font-weight:600">${escapeHtml(hospitalInfo.hospitalName)}</p>` : '';
    win.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>WR Link QC Detail ${escapeHtml(detail.analyte?.code)} L${escapeHtml(detail.level)}</title><style>body{font-family:Arial,'Noto Sans Thai',sans-serif;font-size:12px;color:#1e293b;margin:20px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #cbd5e1;padding:5px 7px;text-align:left}th{background:#f8fafc}h1{font-size:18px;margin:0 0 4px}h2{font-size:14px;margin:16px 0 8px}svg{max-width:100%;height:auto}</style></head><body><h1>WR Link — QC Detail: ${escapeHtml(detail.analyte?.code)} (Level ${escapeHtml(detail.level)})</h1>${hospLine}<p><b>Instrument:</b> ${escapeHtml(detail.instrument?.code)} (${escapeHtml(detail.instrument?.facility || '—')}) &nbsp; <b>Lot:</b> ${escapeHtml(detail.lot?.qcName || '')} / ${escapeHtml(detail.lot?.lotNumber || '')} &nbsp; <b>Quoted:</b> mean ${escapeHtml(fmt(detail.quoted?.mean, decimals))}, SD ${escapeHtml(fmt(detail.quoted?.sd, decimals + 1))} &nbsp; <b>Calculated:</b> mean ${escapeHtml(fmt(detail.calculated?.mean, decimals))}, SD ${escapeHtml(fmt(detail.calculated?.sd, decimals + 1))}, CV ${escapeHtml(fmt(detail.calculated?.cv, 2))}% &nbsp; <b>Bias:</b> ${escapeHtml(fmt(detail.bias, 2))}% &nbsp; <b>Sigma:</b> ${escapeHtml(fmt(detail.sigma, 2))} &nbsp; <b>TEa:</b> ${escapeHtml(teaText)}</p>${svgHtml}<h2>Results (${series.length})</h2><table><thead><tr><th>Date/Time</th><th>Value</th><th>Z</th><th>Rule flags</th><th>Status</th><th>User</th><th>Comment</th></tr></thead><tbody>${rowsHtml}</tbody></table></body></html>`);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 400);
  }

  // ---------- wire up ----------
  document.querySelectorAll('.card-tab[data-results-tab]').forEach((btn) => {
    btn.addEventListener('click', () => setResultsTab(btn.dataset.resultsTab));
  });

  document.querySelectorAll('.agg-lj-mode-btn[data-lj-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = btn.dataset.ljMode;
      aggLjMode = m === 'all' || m === 'youden' ? m : 'level';
      document.querySelectorAll('.agg-lj-mode-btn[data-lj-mode]').forEach((el) => {
        el.classList.toggle('active', el.dataset.ljMode === aggLjMode);
      });
      renderAggregateLeveyJennings(currentResults);
    });
  });

  $('#aggLjTestSelect')?.addEventListener('change', (event) => {
    aggLjSelectedTest = event.target.value || 'All';
    renderAggregateLeveyJennings(currentResults);
  });

  $('#aggYoudenPair')?.addEventListener('change', (event) => {
    aggYoudenPair = event.target.value || '1-2';
    renderAggregateLeveyJennings(currentResults);
  });

  $('#aggLjShowLines')?.addEventListener('change', (event) => {
    aggLjShowLines = Boolean(event.target.checked);
    renderAggregateLeveyJennings(currentResults);
  });

  $('#detailYoudenPair')?.addEventListener('change', (event) => {
    detailYoudenPair = event.target.value || '1-2';
    if (detailChartMode === 'youden' && currentCompareLevels) {
      renderYoudenDetailChart(currentCompareLevels);
    }
  });

  $('#detailLjShowLines')?.addEventListener('change', (event) => {
    detailLjShowLines = Boolean(event.target.checked);
    if (!currentDetail) return;
    if (detailChartMode === 'youden' && currentCompareLevels) {
      renderYoudenDetailChart(currentCompareLevels);
    } else if (detailChartMode === 'multi' && currentCompareLevels) {
      renderMultiLevelDetailChart(currentCompareLevels);
    } else {
      renderLeveyJennings(currentDetail);
    }
  });

  $('#aggLjLevelToggles')?.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener('change', () => {
      if (cb.checked) aggLjEnabledLevels.add(cb.value);
      else aggLjEnabledLevels.delete(cb.value);
      cb.closest('.level-toggle-chip')?.classList.toggle('active', cb.checked);
      renderAggregateLeveyJennings(currentResults);
    });
  });

  document.querySelectorAll('[data-detail-chart]').forEach((btn) => {
    btn.addEventListener('click', () => setDetailChartMode(btn.dataset.detailChart));
  });

  function applyActiveFilters() {
    loadResults();
    if (!$('#summaryView')?.classList.contains('hidden')) loadSummary();
  }

  applyBtn?.addEventListener('click', applyActiveFilters);

  ['instrumentFilter', 'lotFilter', 'facilityFilter', 'testFilter', 'levelFilter', 'statusFilter', 'filterFrom', 'filterTo'].forEach((id) => {
    $(`#${id}`)?.addEventListener('change', applyActiveFilters);
  });

  resetBtn?.addEventListener('click', () => {
    ['instrumentFilter', 'lotFilter', 'facilityFilter', 'testFilter', 'levelFilter', 'statusFilter'].forEach((id) => {
      const el = $(`#${id}`);
      if (el) el.value = 'All';
    });
    const fromEl = $('#filterFrom');
    const toEl = $('#filterTo');
    if (fromEl) fromEl.value = '';
    if (toEl) toEl.value = '';
    applyActiveFilters();
  });

  $('#mobileMenu')?.addEventListener('click', () => {
    const sidebar = $('.sidebar');
    if (!sidebar) return;
    let isOpen = false;
    if (window.innerWidth <= 960) {
      isOpen = sidebar.classList.toggle('open');
    } else {
      const collapsed = document.body.classList.toggle('sidebar-collapsed');
      isOpen = !collapsed;
      setTimeout(() => {
        if (!$('#resultsView')?.classList.contains('hidden')) resultsTable?.redraw(true);
        if (!$('#summaryView')?.classList.contains('hidden')) summaryTable?.redraw(true);
        if (!$('#labReceiveView')?.classList.contains('hidden')) window.LabReceiveUI?.redraw();
      }, 240);
    }
    $('#mobileMenu')?.setAttribute('aria-expanded', String(isOpen));
  });

  $('#logoutBtn')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    if (btn) btn.disabled = true;
    try {
      await fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${session.token}` } });
    } catch {}
    try { localStorage.removeItem('bloodgas_qc_session'); } catch {}
    window.location.href = '/login.html';
  });

  $('#closeQcDetail')?.addEventListener('click', closeQcDetail);
  qcDetailModal?.addEventListener('click', (event) => {
    if (event.target.id === 'qcDetailModal') closeQcDetail();
  });
  $('#detailExportPdf')?.addEventListener('click', printDetail);
  $('#detailExportExcel')?.addEventListener('click', () => {
    if (!currentDetail) return;
    const headers = ['Date/Time', 'Value', 'Z', 'Rule flags', 'Status', 'User', 'Comment'];
    exportXls(
      headers,
      (point) => [point.sampleDate, point.value, point.z, (point.flags || []).join('|'), point.interpretation, point.operatorId, point.comment],
      currentDetail.series || [],
      `qc-detail-${currentDetail.analyte?.code || 'test'}-L${currentDetail.level ?? ''}`
    );
  });

  $('#exportResultsCsv')?.addEventListener('click', () => exportTable(currentResults, resultHeaders, resultValues, 'wr-link-qc-results'));
  $('#exportResultsXls')?.addEventListener('click', () => exportXls(resultHeaders, resultValues, currentResults, 'wr-link-qc-results'));
  $('#exportSummaryCsv')?.addEventListener('click', () => exportTable(summaryData, summaryHeaders, summaryValues, 'wr-link-qc-summary'));
  $('#exportSummaryXls')?.addEventListener('click', () => exportXls(summaryHeaders, summaryValues, summaryData, 'wr-link-qc-summary'));

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!$('#formModal')?.classList.contains('hidden')) {
      window.SettingsUI?.closeFormModal();
    } else if (!qcDetailModal?.classList.contains('hidden')) {
      closeQcDetail();
    } else if ($('.sidebar')?.classList.contains('open')) {
      $('.sidebar')?.classList.remove('open');
      $('#mobileMenu')?.setAttribute('aria-expanded', 'false');
    }
  });

  // Debounced resize handler so Tabulator tables stay responsive
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!$('#resultsView')?.classList.contains('hidden')) resultsTable?.redraw(true);
      if (!$('#summaryView')?.classList.contains('hidden')) summaryTable?.redraw(true);
      if (!$('#labReceiveView')?.classList.contains('hidden')) window.LabReceiveUI?.redraw();
    }, 150);
  });

  window.AppUI = {
    toast,
    refreshOptions: () => loadOptions().catch(() => {})
  };

  // ---------- boot ----------
  async function waitForTabulator(timeoutMs = 8000) {
    const start = Date.now();
    while (!window.Tabulator && Date.now() - start < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!window.Tabulator) throw new Error('โหลดตารางข้อมูลไม่สำเร็จ กรุณารีเฟรชหน้าเว็บ');
  }

  (async function boot() {
    try {
      loadAppInfo();
      await waitForTabulator();
      await loadOptions();
      // default filter: วันนี้ถอยหลัง 30 วัน (local date)
      const toLocalIsoDate = (date) => {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
      };
      const today = new Date();
      const from = new Date(today);
      from.setDate(from.getDate() - 30);
      const fromEl = $('#filterFrom');
      const toEl = $('#filterTo');
      if (fromEl) fromEl.value = toLocalIsoDate(from);
      if (toEl) toEl.value = toLocalIsoDate(today);
      setView('labReceive');
    } catch (error) {
      toast(error.message || 'โหลดข้อมูลไม่สำเร็จ', true);
    }
  })();
})();
