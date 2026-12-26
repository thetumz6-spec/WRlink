// ค่า TEa เริ่มต้นจาก CLIA 2024 (analyte ที่ CLIA ไม่ระบุ ใช้ Ricos 2020 biological variation)
// ใช้ตอนสร้าง analyte ใหม่ — ค่าในระบบแก้ไขได้ผ่านหน้าตั้งค่า (analyte_settings)
export const TEA_DEFAULTS = {
  pH: { mode: 'clia2024', value: 0.04, unit: 'abs', note: 'CLIA 2024: ±0.04 pH units' },
  pCO2: { mode: 'clia2024', value: 5.0, unit: 'abs', note: 'CLIA: ±5 mmHg หรือ ±8% (เลือกค่าที่ใหญ่กว่า)' },
  pO2: { mode: 'clia2024', value: 5.0, unit: 'abs', note: 'CLIA: ±5 mmHg หรือ ±3% (เลือกค่าที่ใหญ่กว่า)' },
  Hct: { mode: 'clia2024', value: 6.0, unit: 'pct', note: 'CLIA 2024: ±6%' },
  Na: { mode: 'clia2024', value: 4.0, unit: 'abs', note: 'CLIA 2024: ±4 mmol/L' },
  K: { mode: 'clia2024', value: 0.5, unit: 'abs', note: 'CLIA 2024: ±0.5 mmol/L' },
  Cl: { mode: 'clia2024', value: 5.0, unit: 'pct', note: 'CLIA 2024: ±5%' },
  iCa: { mode: 'ricos2020', value: 3.0, unit: 'pct', note: 'Ricos 2020 (biological variation) — CLIA ไม่ระบุ iCa, ปรับได้' },
  Glu: { mode: 'clia2024', value: 10.0, unit: 'pct', note: 'CLIA: ±10% หรือ ±5.4 mg/dL (เลือกค่าที่ใหญ่กว่า)' },
  Lac: { mode: 'ricos2020', value: 20.0, unit: 'pct', note: 'Ricos 2020 (biological variation) — CLIA ไม่ระบุ Lactate, ควรยืนยันค่า' }
};

export const WESTGARD_DEFAULT = { r12s: 1, r13s: 1, r22s: 1, r4s: 1, r41s: 1, r10x: 1 };

/** คืนค่า TEa เริ่มต้นของ analyte (fallback: none) */
export function getTeaDefault(code) {
  const found = TEA_DEFAULTS[code];
  if (found) return { ...found };
  return { mode: 'none', value: null, unit: 'abs', note: 'ยังไม่ระบุเกณฑ์ — กำหนดเอง' };
}
