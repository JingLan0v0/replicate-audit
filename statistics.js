/* ================================================================
 * statistics.js — 实验单位聚合 + 等方差双侧两独立样本 t 检验
 * 离线可用，零依赖。与 audit.js / app.js 同域加载。
 *
 * 暴露：window.Statistics
 *   .aggregateByUnit(groupResults)
 *   .equalVarTTest(x1, x2)
 *   .formatNum(x, digits)
 * ================================================================ */

(function (global) {
  'use strict';

  /* ---------- lnGamma (Lanczos) ---------- */
  function lnGamma(z) {
    if (z <= 0) return Infinity;
    const g = 7;
    const c = [
      0.99999999999980993,
      676.5203681218851,
      -1259.1392167224028,
      771.32342877765313,
      -176.61502916214059,
      12.507343278686905,
      -0.13857109526572012,
      9.9843695780195716e-6,
      1.5056327351493116e-7,
    ];
    if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
    z -= 1;
    let x = c[0];
    for (let i = 1; i < c.length; i++) x += c[i] / (z + i);
    const t = z + g + 0.5;
    return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
  }

  /* ---------- 正则化不完全 Beta 函数 I_x(a, b) ----------
   * 采用 Numerical Recipes 3rd ed §6.4 的稳定连分数实现。
   * 对称分支：x > (a+1)/(a+b+2) 时返回 1 - I_{1-x}(b, a)。
   */
  function betai(x, a, b) {
    if (!(a > 0 && b > 0)) return NaN;
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b)
      + a * Math.log(x) + b * Math.log(1 - x));
    if (x < (a + 1) / (a + b + 2)) {
      return bt * betacf(x, a, b) / a;
    } else {
      return 1 - bt * betacf(1 - x, b, a) / b;
    }
  }

  // Numerical Recipes §6.4 / DLMF 63.17.2 连分数
  function betacf(x, a, b) {
    const maxIter = 200;
    const eps = 3e-16;
    const fpmin = 1e-300;
    let qab = a + b;
    let qap = a + 1;
    let qam = a - 1;
    let c = 1;
    let d = 1 - qab * x / qap;
    if (Math.abs(d) < fpmin) d = fpmin;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= maxIter; m++) {
      const m2 = 2 * m;
      // 偶数步
      let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < fpmin) d = fpmin;
      c = 1 + aa / c;
      if (Math.abs(c) < fpmin) c = fpmin;
      d = 1 / d;
      h *= d * c;
      // 奇数步
      aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < fpmin) d = fpmin;
      c = 1 + aa / c;
      if (Math.abs(c) < fpmin) c = fpmin;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < eps) break;
    }
    return h;
  }

  /* ---------- t 分布 CDF / 分位数 ----------
   * F(t; df) = 0.5 * (1 + sign(t) * I_{df/(df+t^2)}(df/2, 1/2))
   * 当 t < 0 时用对称性。
   */
  function tCdf(t, df) {
    if (df <= 0 || !Number.isFinite(df)) return NaN;
    if (!Number.isFinite(t)) return NaN;
    if (t === 0) return 0.5;
    const a = df / 2;
    const b = 0.5;
    const x = df / (df + t * t);
    // P(T > |t|) = 0.5 * I_x(df/2, 1/2)
    // 所以 t > 0 时 F(t) = 1 - P(T > t) = 1 - 0.5 * I
    //       t < 0 时 F(t) = P(T <= t) = P(T > |t|) = 0.5 * I
    const I = betai(x, a, b);
    if (t > 0) return 1 - 0.5 * I;
    return 0.5 * I;
  }

  // 二分法找分位数（CDF 单调）
  function tQuantile(p, df) {
    if (df <= 0 || !Number.isFinite(df)) return NaN;
    if (p <= 0) return -Infinity;
    if (p >= 1) return Infinity;

    const isLeft = p < 0.5;
    const target = isLeft ? 1 - p : p; // 映射到右侧尾部

    // 找区间 [lo, hi]
    let lo = 0, hi = 1;
    let hiVal = tCdf(hi, df);
    while (hiVal < target && hi < 1e10) {
      lo = hi;
      hi *= 2;
      hiVal = tCdf(hi, df);
    }
    // 二分
    let mid = 0;
    for (let i = 0; i < 160; i++) {
      mid = (lo + hi) * 0.5;
      const v = tCdf(mid, df);
      if (Math.abs(v - target) < 1e-15 * Math.max(target, 1 - target)) break;
      if (v < target) lo = mid;
      else hi = mid;
    }
    const tVal = (lo + hi) * 0.5;
    return isLeft ? -tVal : tVal;
  }

  /* ---------- 等方差双侧两独立样本 t 检验 ---------- */

  function mean(arr) { let s = 0; for (const v of arr) s += v; return s / arr.length; }
  function sampleVar(arr, m) {
    if (arr.length < 2) return NaN;
    let s = 0; for (const v of arr) { const d = v - m; s += d * d; }
    return s / (arr.length - 1);
  }

  function equalVarTTest(x1, x2) {
    const out = { ok: false };
    if (!Array.isArray(x1) || !Array.isArray(x2)) { out.reason = '两组输入必须是数组'; return out; }

    // 检查每个输入都是有限数字——不静默删值，避免样本量被暗中改变
    const checkFinite = (arr) => {
      for (const v of arr) {
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          return false;
        }
      }
      return true;
    };
    if (!checkFinite(x1) || !checkFinite(x2)) {
      out.reason = '输入数组中包含非数值或非有限值（NaN、Infinity、null 等）';
      return out;
    }

    const n1 = x1.length, n2 = x2.length;
    if (n1 < 2 || n2 < 2) { out.reason = `每组至少需要 2 个有效读数（当前 n₁=${n1}, n₂=${n2}）`; return out; }

    const m1 = mean(x1), m2 = mean(x2);
    const v1 = sampleVar(x1, m1), v2 = sampleVar(x2, m2);
    if (!Number.isFinite(v1) || !Number.isFinite(v2)) { out.reason = '无法计算组内方差'; return out; }
    if (v1 === 0 && v2 === 0) { out.reason = '两组都没有组内变异，无法计算 t 检验'; return out; }

    const df = n1 + n2 - 2;
    const pooledVar = ((n1 - 1) * v1 + (n2 - 1) * v2) / df;
    const se = Math.sqrt(pooledVar * (1 / n1 + 1 / n2));
    if (se === 0) { out.reason = '标准误为零，t 无定义'; return out; }

    const meanDiff = m1 - m2;
    const t = meanDiff / se;
    // 直接用正则化不完全 Beta 计算双侧尾概率
    // p = 2·P(T > |t|) = I_{df/(df+t²)}(df/2, 1/2)   （这是双侧公式）
    const x = df / (df + t * t);
    const a = df / 2;
    const b = 0.5;
    let pTwoSided = betai(x, a, b);
    // 对称 + 边界保护
    pTwoSided = Math.min(1, Math.max(0, pTwoSided));

    const tcrit975 = tQuantile(0.975, df);
    const half = tcrit975 * se;
    const ci95 = [meanDiff - half, meanDiff + half];

    if (!Number.isFinite(pTwoSided) || !Number.isFinite(tcrit975)) { out.reason = '数值计算失败'; return out; }

    return { ok: true, meanDiff, n1, n2, df, t, pTwoSided, ci95 };
  }

  /* ---------- 按实验单位聚合 ---------- */

  function aggregateByUnit(groupResults) {
    const out = Object.create(null);
    for (const g of Object.keys(groupResults)) {
      const res = [];
      const units = groupResults[g].unitDetails;
      for (const u of Object.keys(units).sort()) {
        const d = units[u];
        let s = 0; for (const v of d.values) s += v;
        res.push({ unitId: u, mean: s / d.values.length, lines: d.lines.slice(), values: d.values.slice() });
      }
      out[g] = res;
    }
    return out;
  }

  /* ---------- 格式化 ---------- */

  function formatNum(x, digits) {
    if (!Number.isFinite(x)) return String(x);
    if (typeof digits !== 'number' || digits < 0) digits = 6;
    return Number(x.toFixed(digits)).toString();
  }

  /**
   * p 值格式化 —— 页面渲染和 Markdown 报告共用
   *   - 非有限值 → 原样字符串
   *   - 0 < p < 1e-6 → 科学计数法，保留 6 位有效数字
   *   - p ≥ 1e-6 → 与 formatNum(x, 6) 一致（去掉末尾多余零）
   *   - p = 0 或 p = 1 → 直接显示 "0" / "1"
   */
  function formatPValue(p) {
    if (!Number.isFinite(p)) return String(p);
    if (p <= 0) return '0';
    if (p >= 1) return '1';
    if (p < 1e-6) {
      // 6 位有效数字的科学计数法，去掉小数点后尾随零
      const s = p.toPrecision(6).replace(/\.?0+e/, 'e');
      return s;
    }
    return formatNum(p, 6);
  }

  global.Statistics = {
    equalVarTTest, aggregateByUnit, formatNum, formatPValue,
    _betaI: betai, _tCdf: tCdf, _tQuantile: tQuantile, _lnGamma: lnGamma,
  };
})(window);
