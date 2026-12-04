/* ================================================================
 * app.js · 页面状态、交互和文件读写
 * 依赖 window.Audit（audit.js）
 * 核心：
 *   - 统一核对条件解析/映射/校验无错 + 恰好两组 + 无跨组冲突
 *   - 异步竞态 token 防文件读取覆盖
 *   - 导入新文件清空 n 和实验单位含义（非恢复样例）
 *   - 状态 DOM 节点用 data-group-index 而非组名做引用
 *   - state.annotatedN / groupResults 用 Object.create(null)
 *   - 下载前二次检查同一套条件
 * ================================================================ */
(function () {
  'use strict';

  const Audit = window.Audit;
  if (!Audit) {
    console.error('audit.js 未正确加载');
    return;
  }

  /* ---------- 全局状态 ---------- */
  const state = {
    sourceFileName: '自制样例',
    parsed: null,
    colMap: { group: -1, unit: -1, value: -1 },
    unitMeaning: '',
    annotatedN: Object.create(null),
    groupResults: Object.create(null),
    conflicts: [],
    errors: [], // 当前展示的错误（解析 + 映射 + 校验 + 恰好两组）
    hasValidData: false, // 数据有效且恰好两组且无冲突
    // 额外用于状态 DOM 索引
    groupKeys: [], // 当前有效数据的组名列表，稳定顺序
    // 竞态 token
    loadSeq: 0,
  };

  /* ---------- DOM ---------- */
  const $ = (id) => document.getElementById(id);
  const fileInput = $('file-input');
  const btnResetSample = $('btn-reset-sample');
  const filenameDisplay = $('filename-display');
  const sectionPreviewMapping = $('section-preview-mapping');
  const previewTable = $('preview-table');
  const mapGroupSel = $('map-group');
  const mapUnitSel = $('map-unit');
  const mapValueSel = $('map-value');
  const mappingError = $('mapping-error');
  const unitMeaningInput = $('unit-meaning');
  const sectionErrors = $('section-errors');
  const errorList = $('error-list');
  const sectionResults = $('section-results');
  const resultsGrid = $('results-grid');
  const conflictBox = $('conflict-box');
  const conflictList = $('conflict-list');
  const sectionDownload = $('section-download');
  const btnDownload = $('btn-download');
  const downloadStatus = $('download-status');

  /* ================================================================
   * loadCSV —— 统一入口，重置所有状态
   * opts.seq 调用方已预占坑的 seq；不传则自增（每次导入/恢复只增一次）
   * 非 forceDefaults 时清空 meaning 和 n
   * ================================================================ */
  function loadCSV(rawText, fileName, opts) {
    const options = opts || {};
    const mySeq = options.seq != null ? options.seq : ++state.loadSeq;

    // 先锁列映射和实验单位输入（解析完成后统一解锁）
    mapGroupSel.disabled = true;
    mapUnitSel.disabled = true;
    mapValueSel.disabled = true;
    unitMeaningInput.disabled = true;

    // 立刻清空旧结果
    state.sourceFileName = fileName;
    state.unitMeaning = options.forceDefaults ? Audit.DEFAULT_UNIT_MEANING : '';
    state.annotatedN = Object.create(null);
    state.groupResults = Object.create(null);
    state.conflicts = [];
    state.errors = [];
    state.hasValidData = false;
    state.groupKeys = [];

    // 立即停用下载 + 隐藏结果 + 清空下载状态
    btnDownload.disabled = true;
    downloadStatus.textContent = '';
    hideResults();
    renderErrors(); // 清空显示的错误

    unitMeaningInput.value = state.unitMeaning;

    // 解析
    const parsed = Audit.parseCSV(rawText);
    if (mySeq !== state.loadSeq) return; // 竞态保护，旧请求被丢弃
    state.parsed = parsed;
    state.errors = parsed.errors.slice();

    // 预览表格
    renderPreview(parsed);
    renderColumnSelects(parsed.headers);

    // 自动匹配
    state.colMap = Audit.autoMapColumns(parsed.headers);
    syncSelectsFromMap();

    // 解析完成，解锁列映射和实验单位输入
    mapGroupSel.disabled = false;
    mapUnitSel.disabled = false;
    mapValueSel.disabled = false;
    unitMeaningInput.disabled = false;

    revalidateAndCount();

    // 如果是恢复样例，回填默认 n
    if (options.forceDefaults) {
      for (const g of Object.keys(state.groupResults)) {
        state.annotatedN[g] = '6';
      }
      renderResults();
      updateDownloadButton();
    }
  }

  /* ---------- 预览 ---------- */
  function renderPreview(parsed) {
    const headers = parsed.headers;
    const rows = parsed.rows.slice(0, 5);

    let html = '<thead><tr>';
    html += '<th class="filename" style="color:#57606a">源行号</th>';
    headers.forEach((h, i) => {
      html += `<th>${escapeHtml(h)} <span class="filename" style="font-size:11px;color:#8c959f">（列${i + 1}）</span></th>`;
    });
    html += '</tr></thead><tbody>';

    if (rows.length === 0) {
      html +=
        '<tr><td colspan="' +
        (headers.length + 1) +
        '" style="text-align:center;color:#8c959f">无数据行</td></tr>';
    } else {
      for (const r of rows) {
        html += `<tr><td class="filename" style="color:#8c959f">L${r.physicalLine}</td>`;
        for (let j = 0; j < headers.length; j++) {
          html += `<td>${escapeHtml(r.fields[j] == null ? '' : String(r.fields[j]))}</td>`;
        }
        html += '</tr>';
      }
    }
    html += '</tbody>';
    previewTable.innerHTML = html;
    sectionPreviewMapping.hidden = false;
  }

  /* ---------- 列映射 ---------- */
  function renderColumnSelects(headers) {
    const build = function () {
      let opt = '<option value="-1">— 未选择 —</option>';
      headers.forEach((h, i) => {
        opt += `<option value="${i}">${escapeHtml(h)}</option>`;
      });
      return opt;
    };
    mapGroupSel.innerHTML = build();
    mapUnitSel.innerHTML = build();
    mapValueSel.innerHTML = build();
  }

  function syncSelectsFromMap() {
    mapGroupSel.value = String(state.colMap.group);
    mapUnitSel.value = String(state.colMap.unit);
    mapValueSel.value = String(state.colMap.value);
  }

  function readColMapFromSelects() {
    state.colMap = {
      group: Number(mapGroupSel.value),
      unit: Number(mapUnitSel.value),
      value: Number(mapValueSel.value),
    };
  }

  /* ================================================================
   * 核心校验：解析 + 映射 + 数据 + 恰好两组 + 无冲突
   * ================================================================ */
  function revalidateAndCount() {
    // 读取中（parsed=null）、解析失败、或列映射 / 实验单位输入被锁
    // → 拒绝重新核对，阻止拿旧数据在读取失败时偷偷出结果
    if (!state.parsed || state.parsed === null) return;
    if (mapGroupSel.disabled) return;

    readColMapFromSelects();

    // 映射错误
    const { group, unit, value } = state.colMap;
    const mappingErrorList = [];
    if (group < 0 || unit < 0 || value < 0) {
      mappingErrorList.push('请为处理组、实验单位编号、读数都选择一列');
    }
    if (group >= 0 && unit >= 0 && group === unit) mappingErrorList.push('处理组和实验单位编号不能映射到同一列');
    if (unit >= 0 && value >= 0 && unit === value) mappingErrorList.push('实验单位编号和读数不能映射到同一列');
    if (group >= 0 && value >= 0 && group === value) mappingErrorList.push('处理组和读数不能映射到同一列');

    mappingError.hidden = mappingErrorList.length === 0;
    mappingError.textContent = mappingErrorList.join('；');

    const parsed = state.parsed;
    if (!parsed || !parsed.headers || parsed.headers.length === 0) {
      state.errors = [{ line: 1, message: 'CSV 解析失败，无法得到表头' }];
      state.hasValidData = false;
      state.groupResults = Object.create(null);
      state.groupKeys = [];
      renderErrors();
      hideResults();
      btnDownload.disabled = true;
      return;
    }

    // 合并所有错误
    const allErrors = parsed.errors.slice();
    for (const m of mappingErrorList) allErrors.push({ line: 1, message: m });

    let validateOut = { records: [], errors: [], groups: [] };
    if (mappingErrorList.length === 0) {
      validateOut = Audit.validateRecords(parsed, state.colMap);
      for (const e of validateOut.errors) allErrors.push(e);
    }

    // 恰好两组检查（只有解析/映射/校验都干净才检查组数）
    let groupCountError = null;
    if (
      mappingErrorList.length === 0 &&
      parsed.errors.length === 0 &&
      validateOut.errors.length === 0
    ) {
      if (validateOut.groups.length === 0) {
        groupCountError = { line: 1, message: '没有有效的处理组，无法进行核对' };
      } else if (validateOut.groups.length !== 2) {
        groupCountError = {
          line: 1,
          message: `当前文件识别到 ${validateOut.groups.length} 个处理组：${validateOut.groups.map(g => '“' + g + '”').join('、')}。本轮只支持恰好两个处理组，请调整数据后重试（只保留一组或新增第三组都会触发此提示）。`,
        };
      }
    }
    if (groupCountError) allErrors.push(groupCountError);

    state.errors = allErrors;
    renderErrors();

    // 统一守卫：只要 allErrors 非空就不计数、不生成正式结论
    // 包括解析错误、映射错误、校验错误、组数不对、无可用记录等
    if (
      allErrors.length > 0 ||
      parsed.errors.length > 0 ||
      mappingErrorList.length > 0 ||
      validateOut.errors.length > 0 ||
      groupCountError ||
      validateOut.records.length === 0
    ) {
      state.hasValidData = false;
      state.groupResults = Object.create(null);
      state.groupKeys = [];
      state.conflicts = [];
      hideResults();
      btnDownload.disabled = true;
      return;
    }

    // 跨组冲突
    const conflicts = Audit.findCrossGroupConflicts(validateOut.records);
    state.conflicts = conflicts;

    if (conflicts.length > 0) {
      // 冲突暂停核对
      state.hasValidData = false;
      state.groupResults = Object.create(null);
      state.groupKeys = [];
      // 显示冲突面板
      hideResults();
      renderConflictOnly();
      btnDownload.disabled = true;
      return;
    }

    // 计数
    state.groupResults = Audit.countGroups(validateOut.records, validateOut.groups);
    state.groupKeys = Object.keys(state.groupResults); // 保存当前顺序

    // 补齐 annotatedN（新组加入 → 清空；旧组保留）
    const newAnnotatedN = Object.create(null);
    for (const g of state.groupKeys) {
      newAnnotatedN[g] = g in state.annotatedN ? state.annotatedN[g] : '';
    }
    state.annotatedN = newAnnotatedN;

    state.hasValidData = true;
    renderResults();
    updateDownloadButton();
  }

  /* ---------- 错误 ---------- */
  function renderErrors() {
    if (!state.errors || state.errors.length === 0) {
      sectionErrors.hidden = true;
      errorList.innerHTML = '';
      return;
    }
    errorList.innerHTML = '';
    for (const e of state.errors) {
      const li = document.createElement('li');
      li.textContent = `第 ${e.line} 行：${e.message}`;
      errorList.appendChild(li);
    }
    sectionErrors.hidden = false;
  }

  /* ---------- 只显示冲突面板 ---------- */
  function renderConflictOnly() {
    // 隐藏结果卡片的主区，但单独显示冲突信息
    sectionResults.hidden = false;
    sectionDownload.hidden = false;
    resultsGrid.innerHTML = '';
    renderConflictPanel();
  }

  function renderConflictPanel() {
    if (!state.conflicts || state.conflicts.length === 0) {
      conflictBox.hidden = true;
      conflictList.innerHTML = '';
      return;
    }
    conflictBox.hidden = false;
    conflictList.innerHTML = '';
    for (const c of state.conflicts) {
      const li = document.createElement('li');
      const grouped = Object.create(null);
      for (const l of c.lines) {
        if (!grouped[l.group]) grouped[l.group] = [];
        grouped[l.group].push(l.line);
      }
      const parts = Object.keys(grouped).map(
        (g) => `组 ${g} 第 ${grouped[g].sort((a, b) => a - b).join(', ')} 行`
      );
      li.textContent = `编号 ${c.unitId} 出现在 ${c.groups.join('、')}；${parts.join('；')}`;
      conflictList.appendChild(li);
    }
  }

  function hideResults() {
    sectionResults.hidden = true;
    sectionDownload.hidden = true;
    resultsGrid.innerHTML = '';
    conflictList.innerHTML = '';
    conflictBox.hidden = true;
  }

  /* ---------- 核对结果 ---------- */
  function renderResults() {
    sectionResults.hidden = false;
    sectionDownload.hidden = false;
    resultsGrid.innerHTML = '';
    renderConflictPanel();

    state.groupKeys.forEach((g, idx) => {
      const r = state.groupResults[g];
      const nVal = state.annotatedN[g] || '';

      const groupDiv = document.createElement('div');
      groupDiv.className = 'group-result';
      groupDiv.dataset.groupIndex = idx;
      groupDiv.innerHTML = `
        <h3 data-group-index="${idx}">处理组：${escapeHtml(g)}</h3>
        <div class="count-row"><span>原始读数条数</span><span class="count-num">${r.readingCount}</span></div>
        <div class="count-row"><span>按编号计实验单位数</span><span class="count-num">${r.uniqueUnitCount}</span></div>
        <div class="n-input-row">
          <label style="font-size:13px;color:#57606a">图注 n：</label>
          <input type="number" min="1" step="1" value="${escapeAttr(nVal)}" data-group-index="${idx}" />
          <span class="status-badge status-invalid" data-status-index="${idx}">请填写 n</span>
        </div>
        <ul class="unit-list"></ul>
      `;
      resultsGrid.appendChild(groupDiv);

      // 填状态
      updateGroupStatusDOM(idx, g);

      // 填单位列表
      const ul = groupDiv.querySelector('.unit-list');
      const unitIds = Object.keys(r.unitDetails).sort();
      for (const u of unitIds) {
        const d = r.unitDetails[u];
        const nReadings = d.lines.length;

        const li = document.createElement('li');
        li.innerHTML = `
          <button type="button">
            <span>${escapeHtml(u)} <span class="filename" style="font-size:12px">（${nReadings} 条读数）</span></span>
          </button>
          <div class="unit-detail"><ul></ul></div>
        `;
        const detailUl = li.querySelector('.unit-detail ul');
        const pairs = d.lines.map((ln, i) => ({ line: ln, raw: d.valueRaws[i] }))
          .sort((a, b) => a.line - b.line);
        for (const p of pairs) {
          const sub = document.createElement('li');
          sub.textContent = `第 ${p.line} 行，读数 ${p.raw}`;
          detailUl.appendChild(sub);
        }
        li.querySelector('button').addEventListener('click', () => {
          li.classList.toggle('expanded');
        });
        ul.appendChild(li);
      }

      // n 输入事件
      const nInput = groupDiv.querySelector('input[type=number]');
      nInput.addEventListener('input', () => {
        state.annotatedN[g] = nInput.value;
        updateGroupStatusDOM(idx, g);
        updateDownloadButton();
      });
    });
  }

  function updateGroupStatusDOM(idx, group) {
    const r = state.groupResults[group];
    if (!r) return;
    const nVal = state.annotatedN[group] || '';
    const nNum = Number(nVal);

    let cls, txt;
    if (nVal === '') {
      cls = 'status-invalid'; txt = '请填写 n';
    } else if (!Number.isFinite(nNum) || !Number.isInteger(nNum) || nNum <= 0) {
      cls = 'status-invalid'; txt = '非法输入（需正整数）';
    } else if (nNum === r.uniqueUnitCount) {
      cls = 'status-match'; txt = '一致';
    } else {
      cls = 'status-mismatch'; txt = '需核对';
    }
    const el = document.querySelector(`[data-status-index="${idx}"]`);
    if (!el) return;
    // 直接在同一个 span 上更新 class 和 textContent，保留 data-status-index
    el.className = 'status-badge ' + cls;
    el.textContent = txt;
  }

  /* ---------- 下载按钮 ---------- */
  function downloadConditions() {
    // 再次走一遍统一条件
    if (!state.hasValidData) return { ok: false, reason: '数据未通过核对（解析/映射/校验有错误、组数不对或存在跨组冲突）' };
    const meaning = (state.unitMeaning || '').trim();
    if (meaning === '') return { ok: false, reason: '请先填写实验单位含义' };
    for (const g of state.groupKeys) {
      const nVal = (state.annotatedN[g] || '').trim();
      const nNum = Number(nVal);
      if (nVal === '' || !Number.isFinite(nNum) || !Number.isInteger(nNum) || nNum <= 0) {
        return { ok: false, reason: '请为两个处理组都填写有效的正整数 n' };
      }
    }
    return { ok: true };
  }

  function updateDownloadButton() {
    const cond = downloadConditions();
    btnDownload.disabled = !cond.ok;
    if (cond.ok) {
      // 状态已经是可下载
    } else {
      downloadStatus.textContent = '';
    }
  }

  /* ---------- HTML 转义 ---------- */
  function escapeHtml(s) {
    if (s == null) return '';
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function escapeAttr(s) {
    return escapeHtml(s).replace(/`/g, '&#96;');
  }

  /* ---------- 事件 ---------- */
  fileInput.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;

    // 【立刻在 arrayBuffer() 之前】占坑 + 彻底清空 + 锁交互 + 停用下载 + 显示读取状态
    const mySeq = ++state.loadSeq;
    state.sourceFileName = file.name;
    state.unitMeaning = '';
    state.annotatedN = Object.create(null);
    state.groupResults = Object.create(null);
    state.conflicts = [];
    state.errors = [{ line: '—', message: `正在读取 ${file.name}…` }];
    state.hasValidData = false;
    state.groupKeys = [];
    state.parsed = null;
    state.colMap = { group: -1, unit: -1, value: -1 };

    // 清空预览 + 清空列映射下拉 options（防止读取时还显示上一份文件的表头）
    previewTable.innerHTML = '';
    mapGroupSel.innerHTML = '<option value="-1">— 未选择 —</option>';
    mapUnitSel.innerHTML = '<option value="-1">— 未选择 —</option>';
    mapValueSel.innerHTML = '<option value="-1">— 未选择 —</option>';
    unitMeaningInput.value = '';

    // 锁所有交互控件 → 读取中 / 失败时无法手动触发重新核对
    mapGroupSel.disabled = true;
    mapUnitSel.disabled = true;
    mapValueSel.disabled = true;
    unitMeaningInput.disabled = true;

    btnDownload.disabled = true;
    downloadStatus.style.color = '#0969da';
    downloadStatus.textContent = `正在读取 ${file.name}…`;
    filenameDisplay.textContent = `当前：${file.name}（读取中）`;
    hideResults();
    renderErrors();

    // 先清空文件选择器 → 让同一路径/同一文件可以再次导入
    fileInput.value = '';

    let text;
    try {
      const buf = await file.arrayBuffer();
      if (mySeq !== state.loadSeq) return; // 后来的请求已经占坑，旧 async 放弃
      const decoder = new TextDecoder('utf-8');
      text = decoder.decode(buf);
      if (mySeq !== state.loadSeq) return;
    } catch (err) {
      if (mySeq !== state.loadSeq) return;
      // 读取失败 → 页面内说明原因，保持列映射/单位输入锁定，保持下载停用
      const msg = (err && err.message ? err.message : String(err)) +
        '（可能文件被占用、损坏或不可读）';
      state.errors = [{ line: '—', message: `读取文件失败：${msg}` }];
      state.hasValidData = false;
      btnDownload.disabled = true;
      downloadStatus.style.color = '#cf222e';
      downloadStatus.textContent = '读取失败';
      filenameDisplay.textContent = `读取失败：${file.name}`;
      hideResults();
      renderErrors();
      // select / unitMeaningInput 保持 disabled，state.parsed 保持 null
      return;
    }

    if (mySeq !== state.loadSeq) return;

    downloadStatus.style.color = '';
    downloadStatus.textContent = '';
    filenameDisplay.textContent = `当前：${file.name}`;

    // 交给 loadCSV，复用同一个 mySeq（一次导入只增一次 loadSeq）
    loadCSV(text, file.name, { forceDefaults: false, seq: mySeq });
  });

  btnResetSample.addEventListener('click', () => {
    // 恢复样例也先占坑，覆盖任何进行中的 async 读取
    const seq = ++state.loadSeq;
    filenameDisplay.textContent = '当前：自制样例';
    loadCSV(Audit.DEFAULT_CSV, '自制样例', { forceDefaults: true, seq });
  });

  [mapGroupSel, mapUnitSel, mapValueSel].forEach((sel) => {
    sel.addEventListener('change', revalidateAndCount);
  });

  unitMeaningInput.addEventListener('input', () => {
    state.unitMeaning = unitMeaningInput.value;
    updateDownloadButton();
  });

  btnDownload.addEventListener('click', () => {
    // 再次检查
    const cond = downloadConditions();
    if (!cond.ok) {
      btnDownload.disabled = true;
      downloadStatus.textContent = '';
      downloadStatus.style.color = '#cf222e';
      downloadStatus.textContent = '无法下载：' + cond.reason;
      return;
    }
    downloadStatus.style.color = '';

    const md = Audit.buildReport({
      sourceFileName: state.sourceFileName,
      unitMeaning: state.unitMeaning,
      groupResults: state.groupResults,
      annotatedN: state.annotatedN,
      conflicts: state.conflicts,
    });
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'replicate-audit-report.md';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    downloadStatus.textContent = '已下载 replicate-audit-report.md';
  });

  /* ---------- 启动 ---------- */
  function bootstrap() {
    filenameDisplay.textContent = '当前：自制样例';
    loadCSV(Audit.DEFAULT_CSV, '自制样例', { forceDefaults: true });
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();
