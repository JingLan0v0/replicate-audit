/* ================================================================
 * audit.js · 严格 CSV 解析
 * 核心修复：
 *   - 物理空行 = 该行没有任何字段（curRow.length===0 且 curField===0）
 *   - 表头前空行检测：逐行 commitRow 时记录
 *   - 未加引号字段遇到 " → 报错
 *   - 闭合引号后只允许 , \r \n 或 EOF
 *   - null-prototype 对象避免 constructor 污染
 *   - 读数保留原始字符串 valueRaw
 * ================================================================ */
(function (global) {
  'use strict';

  const Audit = {};

  Audit.DEFAULT_CSV =
    'group,unit_id,value\r\n' +
    'A,A01,10\r\n' +
    'A,A01,11\r\n' +
    'A,A02,11\r\n' +
    'A,A02,12\r\n' +
    'A,A03,14\r\n' +
    'A,A03,15\r\n' +
    'B,B01,8\r\n' +
    'B,B01,9\r\n' +
    'B,B02,9\r\n' +
    'B,B02,10\r\n' +
    'B,B03,10\r\n' +
    'B,B03,11';

  Audit.DEFAULT_UNIT_MEANING = '独立接受处理的材料编号';

  /* ================================================================
   * parseCSV
   * ================================================================ */
  Audit.parseCSV = function (raw) {
    const result = { headers: [], rows: [], errors: [], hasHeaderBlankLines: false };

    if (typeof raw !== 'string') {
      result.errors.push({ line: 1, message: 'CSV 内容必须是字符串' });
      return result;
    }
    let text = raw.replace(/^\uFEFF/, '');
    if (text.length === 0) {
      result.errors.push({ line: 1, message: '文件为空' });
      return result;
    }

    const n = text.length;
    let i = 0;
    let physicalLine = 1;
    let curField = '';
    let curRow = [];
    let rowStartLine = 1;

    let state = 'start'; // start / unquoted / quoted / afterQuote
    let preHeaderBlankSeen = false;

    // 提交当前行
    const commitRow = () => {
      if (curRow.length === 0) {
        // 物理空行（没有任何字段）
        if (result.rows.length === 0) preHeaderBlankSeen = true;
        // 物理空行不计入 rows
      } else {
        result.rows.push({ physicalLine: rowStartLine, fields: curRow.slice() });
      }
      curRow = [];
    };

    const onLineEnd = () => {
      // 提交最后一个字段，然后提交行
      curRow.push(curField);
      curField = '';
      commitRow();
      physicalLine++;
      rowStartLine = physicalLine;
      state = 'start';
    };

    const onPhysicalEmptyLine = () => {
      // 物理空行：state=start 立即遇到换行
      // 不 push 任何字段，直接 commitRow
      commitRow(); // curRow 仍然是 []
      physicalLine++;
      rowStartLine = physicalLine;
      state = 'start';
    };

    while (i < n) {
      const ch = text[i];

      if (state === 'start') {
        if (ch === '"') {
          state = 'quoted';
          i++;
        } else if (ch === ',') {
          curRow.push(curField); // push ''
          curField = '';
          i++;
        } else if (ch === '\r') {
          if (i + 1 < n && text[i + 1] === '\n') {
            if (curRow.length === 0 && curField === '') {
              onPhysicalEmptyLine();
            } else {
              curRow.push(curField); curField = '';
              commitRow(); physicalLine++; rowStartLine = physicalLine; state = 'start';
            }
            i += 2;
          } else {
            if (curRow.length === 0 && curField === '') {
              onPhysicalEmptyLine();
            } else {
              curRow.push(curField); curField = '';
              commitRow(); physicalLine++; rowStartLine = physicalLine; state = 'start';
            }
            i++;
          }
        } else if (ch === '\n') {
          if (curRow.length === 0 && curField === '') {
            onPhysicalEmptyLine();
          } else {
            curRow.push(curField); curField = '';
            commitRow(); physicalLine++; rowStartLine = physicalLine; state = 'start';
          }
          i++;
        } else {
          curField += ch;
          state = 'unquoted';
          i++;
        }

      } else if (state === 'unquoted') {
        if (ch === '"') {
          result.errors.push({
            line: physicalLine,
            message: '未加引号的字段里出现了双引号；请用双引号把该字段括起来（如 "A\\"01"）',
          });
          curField += ch;
          i++;
        } else if (ch === ',') {
          curRow.push(curField); curField = '';
          state = 'start';
          i++;
        } else if (ch === '\r') {
          if (i + 1 < n && text[i + 1] === '\n') {
            onLineEnd();
            i += 2;
          } else {
            onLineEnd();
            i++;
          }
        } else if (ch === '\n') {
          onLineEnd();
          i++;
        } else {
          curField += ch;
          i++;
        }

      } else if (state === 'quoted') {
        if (ch === '"') {
          if (i + 1 < n && text[i + 1] === '"') {
            curField += '"';
            i += 2;
          } else {
            state = 'afterQuote';
            i++;
          }
        } else if (ch === '\r') {
          curField += ch;
          physicalLine++;
          if (i + 1 < n && text[i + 1] === '\n') {
            curField += '\n';
            i += 2;
          } else {
            i++;
          }
        } else if (ch === '\n') {
          curField += ch;
          physicalLine++;
          i++;
        } else {
          curField += ch;
          i++;
        }

      } else if (state === 'afterQuote') {
        if (ch === ',') {
          curRow.push(curField); curField = '';
          state = 'start';
          i++;
        } else if (ch === '\r') {
          if (i + 1 < n && text[i + 1] === '\n') {
            onLineEnd();
            i += 2;
          } else {
            onLineEnd();
            i++;
          }
        } else if (ch === '\n') {
          onLineEnd();
          i++;
        } else {
          result.errors.push({
            line: physicalLine,
            message: `闭合双引号后出现非法字符“${ch}”(ASCII ${ch.charCodeAt(0)})；引号字段之后只能是逗号、换行或文件结束`,
          });
          curField += ch;
          state = 'unquoted';
          i++;
        }
      }
    }

    // 文件末尾收尾
    if (state === 'quoted') {
      result.errors.push({
        line: physicalLine,
        message: '文件末尾的字段未闭合双引号；请检查该引号是否配对，或跨行字段是否完整',
      });
    }

    if (state === 'start') {
      if (curRow.length === 0 && curField.length === 0) {
        // 什么都没剩
      } else {
        curRow.push(curField); curField = '';
        commitRow();
      }
    } else if (state === 'unquoted' || state === 'afterQuote') {
      curRow.push(curField); curField = '';
      commitRow();
    }
    // quoted 状态已经报错了，但也要补
    if (state === 'quoted') {
      curRow.push(curField); curField = '';
      commitRow();
    }

    if (result.rows.length === 0) {
      result.errors.push({ line: 1, message: '文件中没有任何数据行（物理空行不计入）' });
      return result;
    }

    if (preHeaderBlankSeen) {
      result.hasHeaderBlankLines = true;
      result.errors.push({
        line: 1,
        message: '首个物理行之前（之间）存在物理空行；请确认这就是你的表头行（表头前不应有物理空行）。目前把第一个非空行当作表头。',
      });
    }

    // 拒绝已闭合的跨行引号字段
    // 在切出表头之前扫描完整行列表，让表头行（result.rows[0]）也被检查到
    // 物理起点用各行的 physicalLine（含表头行）；CRLF 合并为一次物理换行
    for (const r of result.rows) {
      for (const f of r.fields) {
        if (f != null && (f.indexOf('\n') >= 0 || f.indexOf('\r') >= 0)) {
          result.errors.push({
            line: r.physicalLine,
            message: '字段跨行：引号已闭合但字段内包含真实换行符；请把跨行内容拆成单独行，普通带引号逗号、转义双引号和独立空白行不受影响',
          });
          break;
        }
      }
    }

    result.headers = result.rows[0].fields.map((h) => h.trim());
    result.rows = result.rows.slice(1);

    const expectedCols = result.headers.length;
    for (const r of result.rows) {
      if (r.fields.length !== expectedCols) {
        result.errors.push({
          line: r.physicalLine,
          message: `列数与表头不一致（期望 ${expectedCols} 列，实际 ${r.fields.length} 列）；请检查是否有遗漏的逗号、未闭合的引号，或 ",,," 这样的全空字段行`,
        });
      }
    }

    return result;
  };

  /* ================================================================
   * 列名自动匹配（多匹配留空）
   * ================================================================ */
  const GROUP_CANDIDATES = ['group', '处理组', '分组', 'group_name', 'condition'];
  const UNIT_CANDIDATES = ['unit_id', 'unit', '实验单位编号', '实验单位', '编号', '单位编号', 'replicate', 'sample_id', 'id'];
  const VALUE_CANDIDATES = ['value', '读数', 'measurement', 'measurement_value', 'result', 'count'];

  function normalize(s) {
    return s.trim().toLowerCase().replace(/[_\-\s]/g, '');
  }

  function findUniqueHeader(headers, candidates) {
    const normHeaders = headers.map(normalize);
    let firstIdx = -1;
    let matchCount = 0;
    for (const cand of candidates) {
      const normCand = normalize(cand);
      let fromIdx = 0;
      while (fromIdx < normHeaders.length) {
        const idx = normHeaders.indexOf(normCand, fromIdx);
        if (idx < 0) break;
        matchCount++;
        if (firstIdx < 0) firstIdx = idx;
        fromIdx = idx + 1;
      }
    }
    if (matchCount === 1) return firstIdx;
    if (matchCount > 1) return -1;
    return -1;
  }

  Audit.autoMapColumns = function (headers) {
    return {
      group: findUniqueHeader(headers, GROUP_CANDIDATES),
      unit: findUniqueHeader(headers, UNIT_CANDIDATES),
      value: findUniqueHeader(headers, VALUE_CANDIDATES),
    };
  };

  /* ================================================================
   * validateRecords
   * ================================================================ */
  Audit.validateRecords = function (parsed, colMap) {
    const out = { records: [], errors: [], groups: [] };

    if (!parsed || !parsed.headers || parsed.headers.length === 0) {
      out.errors.push({ line: 1, message: '无法确定表头，CSV 解析失败' });
      return out;
    }
    if (
      colMap.group < 0 || colMap.unit < 0 || colMap.value < 0 ||
      colMap.group === colMap.unit || colMap.group === colMap.value || colMap.unit === colMap.value
    ) {
      out.errors.push({ line: 1, message: '处理组、实验单位编号、读数三列必须都已选择且互不相同' });
      return out;
    }

    const groupIdx = colMap.group;
    const unitIdx = colMap.unit;
    const valueIdx = colMap.value;
    const groupSet = new Set();

    for (const row of parsed.rows) {
      const line = row.physicalLine;
      const fields = row.fields;
      if (fields.length !== parsed.headers.length) continue;

      const groupVal = (fields[groupIdx] || '').trim();
      const unitVal = (fields[unitIdx] || '').trim();
      const valueValRaw = (fields[valueIdx] == null ? '' : String(fields[valueIdx])).trim();

      if (groupVal === '') out.errors.push({ line, message: '处理组为空，请填写处理组名称' });
      if (unitVal === '') out.errors.push({ line, message: '实验单位编号缺失，请补上编号' });

      if (valueValRaw === '') {
        out.errors.push({ line, message: '读数为空白，不能当作 0 处理——请补填或删除该行' });
      } else {
        const num = Number(valueValRaw);
        if (!Number.isFinite(num)) {
          out.errors.push({ line, message: `读数 "${valueValRaw}" 不是有限数字，请检查拼写（支持整数、小数、科学记数法）` });
        } else {
          out.records.push({
            physicalLine: line,
            group: groupVal,
            unitId: unitVal,
            value: num,
            valueRaw: valueValRaw,
          });
        }
      }
      if (groupVal !== '') groupSet.add(groupVal);
    }
    out.groups = Array.from(groupSet);
    return out;
  };

  /* ================================================================
   * 跨组冲突、计数、报告
   * ================================================================ */
  Audit.findCrossGroupConflicts = function (records) {
    const byUnit = Object.create(null);
    for (const r of records) {
      if (!byUnit[r.unitId]) byUnit[r.unitId] = { groups: new Set(), lines: [] };
      byUnit[r.unitId].groups.add(r.group);
      byUnit[r.unitId].lines.push({ group: r.group, line: r.physicalLine });
    }
    const conflicts = [];
    for (const unitId of Object.keys(byUnit)) {
      const groups = Array.from(byUnit[unitId].groups);
      if (groups.length > 1) conflicts.push({ unitId, groups, lines: byUnit[unitId].lines });
    }
    return conflicts;
  };

  Audit.countGroups = function (records, groups) {
    const out = Object.create(null);
    for (const g of groups) {
      out[g] = {
        group: g,
        readingCount: 0,
        uniqueUnitCount: 0,
        unitDetails: Object.create(null),
      };
    }
    for (const r of records) {
      const g = r.group;
      if (!out[g]) continue;
      out[g].readingCount += 1;
      if (!out[g].unitDetails[r.unitId]) {
        out[g].unitDetails[r.unitId] = { lines: [], values: [], valueRaws: [] };
      }
      out[g].unitDetails[r.unitId].lines.push(r.physicalLine);
      out[g].unitDetails[r.unitId].values.push(r.value);
      out[g].unitDetails[r.unitId].valueRaws.push(r.valueRaw);
    }
    for (const g of groups) {
      out[g].uniqueUnitCount = Object.keys(out[g].unitDetails).length;
    }
    return out;
  };

  function mdEscape(s) {
    if (s == null) return '';
    return String(s)
      .replace(/\\/g, '\\\\')
      .replace(/\|/g, '\\|')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r');
  }

  Audit.buildReport = function ({ sourceFileName, unitMeaning, groupResults, annotatedN, conflicts }) {
    const lines = [];
    lines.push('# Replicate Audit 报告', '');
    lines.push(`- 来源文件：${sourceFileName}`);
    lines.push(`- 生成时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`);
    lines.push(`- 实验单位含义：${unitMeaning || '（未填写）'}`, '');

    if (conflicts && conflicts.length > 0) {
      lines.push('## ⚠ 跨组编号冲突（暂停核对）', '');
      for (const c of conflicts) {
        lines.push(`- 编号 \`${c.unitId}\` 同时出现在：${c.groups.map((g) => '`' + g + '`').join(', ')}`);
        const grouped = Object.create(null);
        for (const l of c.lines) {
          if (!grouped[l.group]) grouped[l.group] = [];
          grouped[l.group].push(l.line);
        }
        for (const g of Object.keys(grouped)) {
          lines.push(`  - 组 \`${g}\` 涉及行：${grouped[g].sort((a, b) => a - b).join(', ')}`);
        }
      }
      lines.push('');
    }

    lines.push('## 各组核对结果', '');

    for (const g of Object.keys(groupResults)) {
      const r = groupResults[g];
      const nInput = (annotatedN && annotatedN[g] ? annotatedN[g] : '').trim();
      const nNum = Number(nInput);
      let nStatusText = '（未填写图注 n）';
      if (nInput !== '' && Number.isFinite(nNum) && Number.isInteger(nNum) && nNum > 0) {
        nStatusText = nNum === r.uniqueUnitCount ? '✅ 一致' : '❌ 需核对';
      } else if (nInput !== '') {
        nStatusText = '⚠ 非法输入（需正整数）';
      }

      lines.push(`### 处理组：${g}`, '');
      lines.push(`- 原始读数条数：${r.readingCount}`);
      lines.push(`- 按编号计得的实验单位数：${r.uniqueUnitCount}`);
      lines.push(`- 图注填报 n：${nInput || '（未填写）'}  →  ${nStatusText}`, '');
      lines.push('| 实验单位编号 | 源文件行号 | 原始读数 |');
      lines.push('| --- | --- | --- |');
      for (const u of Object.keys(r.unitDetails).sort()) {
        const d = r.unitDetails[u];
        const pairs = d.lines.map((ln, i) => ({ line: ln, raw: d.valueRaws[i] }))
          .sort((a, b) => a.line - b.line);
        lines.push(
          `| ${mdEscape(u)} | ${mdEscape(pairs.map((x) => x.line).join(', '))} | ${mdEscape(pairs.map((x) => x.raw).join(', '))} |`
        );
      }
      lines.push('');
    }

    lines.push('---');
    lines.push('Replicate Audit · 本地离线生成');
    return lines.join('\n');
  };

  global.Audit = Audit;
})(window);
