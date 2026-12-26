// Westgard multirule QC engine (pure function — ไม่แตะ database)
// อ้างอิงแนวทาง CLSI C24-ED3: ประเมินจุดปัจจุบันกับจุดก่อนหน้าภายในชุดเดียวกัน
// (instrument + lot + level + analyte) โดยใช้ z = (x - quoted mean) / quoted SD
//
// rules: { r12s, r13s, r22s, r4s, r41s, r10x } — 1 = เปิด
//   1-2s : 1 จุดอยู่นอก ±2SD                    → warning (ไม่ reject)
//   1-3s : 1 จุดอยู่นอก ±3SD                    → reject (out of control)
//   2-2s : 2 จุดติดกันเกิน ±2SD ฝั่งเดียวกัน       → reject
//   R-4s : 2 จุดติดกัน จุดละฝั่ง เกิน ±2SD (range > 4SD) → reject
//   4-1s : 4 จุดติดกันเกิน ±1SD ฝั่งเดียวกัน       → reject
//   10x  : 10 จุดติดกันอยู่ฝั่งเดียวกันของ mean    → reject
//
// คืนผลต่อจุด: { id, z, flags[], reject, warning } — จุดที่อยู่ในหน้าต่างของ rule
// ที่ผิดจะถูก mark ทั้งหน้าต่าง (retroactive) เพื่อโชว์บน Levey-Jennings chart

export function evaluateSeries(series, target, rules) {
  // รับได้ทั้ง {mean, sd} และแถวจาก qc_lot_targets ({target_mean, target_sd})
  if (!Array.isArray(series) || !series.length) return [];
  const activeRules = rules || {};
  const sd = Number(target?.sd ?? target?.target_sd);
  const mean = Number(target?.mean ?? target?.target_mean);
  if (!Number.isFinite(mean) || !Number.isFinite(sd) || sd <= 0) {
    // ไม่มี target/SD ไม่พอ — ไม่ประเมิน
    return series.map((p) => ({ id: p.id, z: null, flags: [], reject: false, warning: false }));
  }

  const points = series.map((p) => {
    const valid = p.value !== null && p.value !== undefined && p.value !== '' && Number.isFinite(Number(p.value));
    return { ...p, z: valid ? (Number(p.value) - mean) / sd : null, flags: [], reject: false, warning: false };
  });

  // ---- 1-3s ----
  if (activeRules.r13s) {
    for (const p of points) {
      if (p.z !== null && Math.abs(p.z) >= 3) { p.flags.push('1-3s'); p.reject = true; }
    }
  }
  // ---- 1-2s (warning) ----
  if (activeRules.r12s) {
    for (const p of points) {
      if (p.z !== null && Math.abs(p.z) >= 2) { p.flags.push('1-2s'); p.warning = true; }
    }
  }
  // ---- 2-2s: 2 จุดติดกัน |z|>=2 ฝั่งเดียวกัน ----
  if (activeRules.r22s) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]; const b = points[i];
      if (a.z !== null && b.z !== null && Math.abs(a.z) >= 2 && Math.abs(b.z) >= 2 && Math.sign(a.z) === Math.sign(b.z)) {
        for (const p of [a, b]) { addFlag(p, '2-2s'); p.reject = true; }
      }
    }
  }
  // ---- R-4s: 2 จุดติดกัน ฝั่งตรงข้าม เกิน ±2SD (range > 4SD) ----
  if (activeRules.r4s) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]; const b = points[i];
      if (a.z !== null && b.z !== null && ((a.z >= 2 && b.z <= -2) || (a.z <= -2 && b.z >= 2))) {
        for (const p of [a, b]) { addFlag(p, 'R-4s'); p.reject = true; }
      }
    }
  }
  // ---- 4-1s: 4 จุดติดกัน |z|>=1 ฝั่งเดียวกัน ----
  if (activeRules.r41s) {
    for (let i = 3; i < points.length; i++) {
      const window = points.slice(i - 3, i + 1);
      if (window.every((p) => p.z !== null && p.z >= 1) || window.every((p) => p.z !== null && p.z <= -1)) {
        for (const p of window) { addFlag(p, '4-1s'); p.reject = true; }
      }
    }
  }
  // ---- 10x: 10 จุดติดกันอยู่ฝั่งเดียวกันของ mean ----
  if (activeRules.r10x) {
    for (let i = 9; i < points.length; i++) {
      const window = points.slice(i - 9, i + 1);
      if (window.every((p) => p.z !== null && p.z > 0) || window.every((p) => p.z !== null && p.z < 0)) {
        for (const p of window) { addFlag(p, '10x'); p.reject = true; }
      }
    }
  }

  // จุดที่ถูก reject ไม่ถือเป็นแค่ warning อีกต่อไป
  for (const p of points) if (p.reject) p.warning = false;
  return points.map(({ id, z, flags, reject, warning }) => ({ id, z, flags, reject, warning }));
}

function addFlag(point, flag) {
  if (!point.flags.includes(flag)) point.flags.push(flag);
}

/** map ผลการประเมิน → สถานะที่ใช้ในระบบ */
export function classifyPoint({ flags, reject, warning }) {
  if (reject) return { interpretation: 'Out', evalStatus: 'rejected' };
  if (warning) return { interpretation: 'Review', evalStatus: 'pending' };
  return { interpretation: 'Pass', evalStatus: 'accepted' };
}

function parseRunTimestamp(sampleDate) {
  if (!sampleDate) return NaN;
  const iso = String(sampleDate).trim().replace(' ', 'T');
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * Cross-Level Westgard Multirule (CLSI C24):
 * ประเมินกฎข้าม Level 1 / 2 / 3 ภายในรอบตรวจ (analytical run) เดียวกัน:
 *  - R-4s (XL)  : 2 Level ในรอบเดียวกันอยู่คนละฝั่งเกิน ±2SD (ต่างกัน ≥ 4SD) → Random Error
 *  - 2-2s (XL)  : ≥ 2 Level ในรอบเดียวกันเกิน ±2SD ฝั่งเดียวกัน → Systematic Error
 *  - 2of3-2s    : เมื่อมีครบ 3 Level ในรอบเดียวกันและ ≥ 2 Level เกิน ±2SD ฝั่งเดียวกัน → Systematic Error
 */
export function evaluateCrossLevelRuns(levels, rules = {}, { windowMinutes = 60 } = {}) {
  const activeRules = rules || {};
  const check22s = activeRules.r22s !== 0 && activeRules.r22s !== false;
  const checkR4s = activeRules.r4s !== 0 && activeRules.r4s !== false;
  const windowMs = windowMinutes * 60 * 1000;

  const allPts = [];
  for (const lvlObj of levels || []) {
    for (const pt of lvlObj.series || []) {
      if (pt.z === null || pt.z === undefined || !Number.isFinite(Number(pt.z))) continue;
      allPts.push({
        pt,
        level: Number(lvlObj.level),
        z: Number(pt.z),
        ts: parseRunTimestamp(pt.sampleDate),
        dateKey: String(pt.sampleDate || '').slice(0, 10)
      });
    }
  }
  allPts.sort((a, b) => {
    if (Number.isFinite(a.ts) && Number.isFinite(b.ts) && a.ts !== b.ts) return a.ts - b.ts;
    return String(a.pt.sampleDate || '').localeCompare(String(b.pt.sampleDate || ''));
  });

  // จัดกลุ่มเป็น analytical runs (ต่าง Level ภายในกรอบเวลา windowMs หรือวันเดียวกันถ้าไม่มีเวลา)
  const runs = [];
  for (const item of allPts) {
    let targetRun = null;
    for (let i = runs.length - 1; i >= 0; i--) {
      const r = runs[i];
      if (r.byLevel.has(item.level)) continue;
      const sameWindow = Number.isFinite(item.ts) && Number.isFinite(r.lastTs)
        ? Math.abs(item.ts - r.lastTs) <= windowMs
        : item.dateKey && item.dateKey === r.dateKey;
      if (sameWindow) { targetRun = r; break; }
      if (Number.isFinite(item.ts) && Number.isFinite(r.lastTs) && item.ts - r.lastTs > windowMs) break;
    }
    if (!targetRun) {
      targetRun = {
        runTime: item.pt.sampleDate || item.dateKey || '—',
        dateKey: item.dateKey,
        lastTs: item.ts,
        byLevel: new Map()
      };
      runs.push(targetRun);
    }
    targetRun.byLevel.set(item.level, item);
    if (Number.isFinite(item.ts)) targetRun.lastTs = item.ts;
  }

  const alerts = [];
  const markCrossFlag = (pt, flag) => {
    if (!Array.isArray(pt.crossFlags)) pt.crossFlags = [];
    if (!pt.crossFlags.includes(flag)) pt.crossFlags.push(flag);
    if (!Array.isArray(pt.flags)) pt.flags = [];
    if (!pt.flags.includes(flag)) pt.flags.push(flag);
    pt.reject = true;
    pt.warning = false;
  };

  for (const run of runs) {
    const entries = [...run.byLevel.values()].sort((a, b) => a.level - b.level);
    if (entries.length < 2) continue;

    // 1) Cross-Level R-4s (Random error)
    if (checkR4s) {
      const high = entries.filter((e) => e.z >= 2);
      const low = entries.filter((e) => e.z <= -2);
      if (high.length && low.length) {
        const affected = [...high, ...low];
        for (const e of affected) markCrossFlag(e.pt, 'R-4s(XL)');
        alerts.push({
          runTime: run.runTime,
          rule: 'R-4s (Cross-Level)',
          code: 'R-4s(XL)',
          errorType: 'Random Error',
          levels: affected.map((e) => e.level),
          zValues: affected.map((e) => ({ level: e.level, z: e.z })),
          pointIds: affected.map((e) => e.pt.id)
        });
      }
    }

    // 2) Cross-Level 2-2s / 2of3-2s (Systematic error)
    if (check22s) {
      for (const side of ['pos', 'neg']) {
        const matched = entries.filter((e) => (side === 'pos' ? e.z >= 2 : e.z <= -2));
        if (matched.length >= 2) {
          const is2of3 = entries.length >= 3;
          const code = is2of3 ? '2of3-2s' : '2-2s(XL)';
          const label = is2of3 ? '2of3-2s (Cross-Level)' : '2-2s (Cross-Level)';
          for (const e of matched) markCrossFlag(e.pt, code);
          alerts.push({
            runTime: run.runTime,
            rule: label,
            code,
            errorType: `Systematic Error (${side === 'pos' ? '+' : '−'}2SD)`,
            levels: matched.map((e) => e.level),
            zValues: matched.map((e) => ({ level: e.level, z: e.z })),
            pointIds: matched.map((e) => e.pt.id)
          });
        }
      }
    }
  }

  return alerts;
}
