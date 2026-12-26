// สถิติ QC: Calculated mean/SD/CV + Bias% + Sigma metric
// SD ใช้ sample standard deviation (n-1) ตามธรรมเนียม QC ห้องปฏิบัติการ
export function calcStats(values) {
  const nums = (values || [])
    .filter((v) => v !== null && v !== undefined && v !== '')
    .map(Number)
    .filter(Number.isFinite);
  const n = nums.length;
  if (!n) return { n: 0, mean: null, sd: null, cv: null };
  const mean = nums.reduce((s, v) => s + v, 0) / n;
  if (n < 2) return { n, mean, sd: null, cv: null };
  const variance = nums.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  const cv = mean !== 0 ? (sd / Math.abs(mean)) * 100 : null;
  return { n, mean, sd, cv };
}

/**
 * bias + sigma เทียบค่าเป้าหมาย (quoted mean) และ TEa
 * - teaUnit 'pct': TEa เป็น % ของค่าเป้าหมาย → แปลงเป็นค่าสัมบูรณ์ด้วย targetMean
 * - sigma = (TEa(abs) - |bias(abs)|) / SD
 */
export function calcBiasSigma(stats, { targetMean, teaValue, teaUnit }) {
  const result = { bias: null, biasPct: null, teaAbs: null, sigma: null };
  if (!stats || stats.mean === null || stats.mean === undefined) return result;
  if (targetMean === null || targetMean === undefined || !Number.isFinite(Number(targetMean))) return result;
  const target = Number(targetMean);
  const bias = stats.mean - target;
  result.bias = bias;
  result.biasPct = target !== 0 ? (bias / Math.abs(target)) * 100 : null;
  if (Number.isFinite(Number(teaValue)) && Number(teaValue) > 0) {
    const tea = Number(teaValue);
    result.teaAbs = teaUnit === 'pct' ? (Math.abs(target) * tea) / 100 : tea;
    if (stats.sd !== null && stats.sd > 0) {
      result.sigma = (result.teaAbs - Math.abs(bias)) / stats.sd;
    }
  }
  return result;
}

/** ช่วงยอมรับ (control limits) จาก target ± kSD หรือ manual low/high */
export function controlLimits(target, k = 2) {
  if (!target) return null;
  if (target.range_mode === 'manual' && target.low_limit != null && target.high_limit != null) {
    return { low: Number(target.low_limit), high: Number(target.high_limit) };
  }
  const mean = Number(target.target_mean);
  const sd = Number(target.target_sd);
  if (!Number.isFinite(mean) || !Number.isFinite(sd)) return null;
  return { low: mean - k * sd, high: mean + k * sd };
}
