const $ = (selector) => document.querySelector(selector);
const byId = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const stateLabels = {
  not_found: '未找到', incomplete: '记录不完整', profiled: '待确认计划', planned: '待运行统计',
  analyzed: '待保存裁决', complete: '裁决已保存', invalid_artifact: '记录异常',
};
const designLabels = {
  paired: '配对前后测', independent: '两组独立样本', controlled_prepost: '对照组前后测',
};
const verdictLabels = {
  meaningful_improvement_supported: '支持达到实际意义标准',
  no_meaningful_improvement_detected: '未发现达到阈值的改善',
  not_enough_evidence: '证据不足，暂不能判断',
};
const colors = { before: '#8ab4ff', after: '#62e4c4', difference: '#ffbd74' };

let selectedRunId = '';
let selectedSnapshot = null;
let runSummaries = [];
let nextOffset = 0;
let hasMore = false;
let snapshotController = null;
let activeChart = 'estimate';
let listBusy = false;
let detailErrorActive = false;
let listErrorActive = false;

function element(tag, className = '', text = '') {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined && text !== null) item.textContent = String(text);
  return item;
}

function announceStatus(message) {
  const target = byId('workbench-announcement');
  if (target && target.textContent !== message) target.textContent = message;
}

function setTextIfChanged(target, message) {
  if (target && target.textContent !== message) target.textContent = message;
}

function svgElement(tag, attributes = {}, text = '') {
  const item = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes)) item.setAttribute(key, String(value));
  if (text !== '') item.textContent = String(text);
  return item;
}

function finite(value) { return typeof value === 'number' && Number.isFinite(value); }
function fmt(value, digits = 3) { return finite(value) ? value.toLocaleString('zh-CN', { maximumFractionDigits: digits }) : '未提供'; }
function pFmt(value) {
  if (!finite(value)) return '未提供';
  if (value < 0.001) return '< 0.001';
  return value.toLocaleString('zh-CN', { maximumSignificantDigits: 3 });
}
function unit(request) { return request?.outcome_unit ? ` ${request.outcome_unit}` : ''; }
function isBinaryOutcome(request, analysis) {
  return request?.study_suitability?.outcome_type === 'binary' || analysis?.method_id === 'fisher_exact_risk_difference_newcombe_v1';
}
function rateFmt(value) { return finite(value) ? `${fmt(value * 100)}%` : '未提供'; }
function differenceFmt(value, request, analysis) {
  return isBinaryOutcome(request, analysis) ? `${fmt(value * 100)} 个百分点` : `${fmt(value)}${unit(request)}`;
}
function intervalFmt(interval, request, analysis) {
  return Array.isArray(interval) && interval.length === 2
    ? `[${differenceFmt(interval[0], request, analysis)}, ${differenceFmt(interval[1], request, analysis)}]`
    : '未提供';
}
function thresholdFmt(value, request, analysis) { return differenceFmt(value, request, analysis); }
function estimateLabel(request, analysis) { return isBinaryOutcome(request, analysis) ? '风险差（事件率差）' : '均值差'; }
function safeDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
}
function appendParagraph(parent, text, className = '') {
  if (!text) return;
  parent.append(element('p', className, text));
}
function appendList(parent, title, items, className = '') {
  if (!Array.isArray(items) || !items.length) return;
  const block = element('div', className);
  block.append(element('h3', '', title));
  const list = element('ul');
  for (const value of items) list.append(element('li', '', value));
  block.append(list);
  parent.append(block);
}

function decisionInterpretations(request, analysis, verdict) {
  const interval = analysis?.mean_difference_ci;
  const threshold = request?.meaningful_improvement_threshold;
  const confidence = Math.round((finite(analysis?.confidence_level) ? analysis.confidence_level : 0.95) * 100);
  const direction = request?.improvement_direction;
  const directionLabel = direction === 'decrease' ? '下降' : direction === 'increase' ? '上升' : '未明确';
  const estimate = analysis?.mean_difference_after_minus_before;
  const validInterval = Array.isArray(interval) && interval.length === 2 && interval.every(finite);
  const validThreshold = finite(threshold) && threshold >= 0;

  if (!validInterval || !validThreshold || !['increase', 'decrease'].includes(direction)) {
    return {
      professional: '当前记录缺少有效的置信区间、预设阈值或改善方向，工作台无法自动生成数值解释。请检查分析计划和统计结果。',
      plain: '现在还缺少判断所需的关键数字，先核对分析计划和统计结果，再解读这项裁决。',
    };
  }

  const lower = Math.min(...interval);
  const upper = Math.max(...interval);
  const delta = direction === 'increase' ? threshold : -threshold;
  const binary = isBinaryOutcome(request, analysis);
  const intervalText = `${confidence}% 置信区间 ${intervalFmt([lower, upper], request, analysis)}`;
  const estimateText = finite(estimate) ? `估计${binary ? '风险差（比较组事件率 − 参考组事件率）' : '均值差'}为 ${differenceFmt(estimate, request, analysis)}；` : '';
  const thresholdText = `预设的${directionLabel}改善阈值 δ 为 ${thresholdFmt(threshold, request, analysis)}`;
  const category = verdict?.category;

  if (!verdict) {
    return {
      professional: `${estimateText}${intervalText}。${thresholdText}。统计结果已保存，但裁决尚未保存，因此目前没有正式的阈值判断。`,
      plain: '数值已经算出，但“是否达到预先设定的实际意义标准”还没有保存结论。',
    };
  }

  if (category === 'meaningful_improvement_supported') {
    const intervalBeyondThreshold = direction === 'increase' ? lower > delta : upper < delta;
    if (intervalBeyondThreshold) {
      const professionalRelation = direction === 'increase'
        ? `置信区间下限 ${differenceFmt(lower, request, analysis)} 高于阈值 ${thresholdFmt(threshold, request, analysis)}`
        : `置信区间上限 ${differenceFmt(upper, request, analysis)} 低于下降界线 −δ（${thresholdFmt(-threshold, request, analysis)}）`;
      return {
        professional: `${estimateText}${intervalText}。${thresholdText}。${professionalRelation}，整个区间都落在预设的有意义改善范围内；按本次规则，结果支持改善幅度超过该标准。`,
        plain: `即使按区间中较保守的一端来看，改善幅度仍超过你事先设定的门槛。因此，这份数据支持“改善达到了实际意义标准”。`,
      };
    }
  }

  if (category === 'no_meaningful_improvement_detected') {
    const excludesThreshold = direction === 'increase' ? upper < threshold : lower > -threshold;
    if (excludesThreshold) {
      const professionalRelation = direction === 'increase'
        ? `区间上限 ${differenceFmt(upper, request, analysis)} 低于改善阈值 ${thresholdFmt(threshold, request, analysis)}`
        : `区间下限 ${differenceFmt(lower, request, analysis)} 高于下降界线 −δ（${thresholdFmt(-threshold, request, analysis)}）`;
      return {
        professional: `${estimateText}${intervalText}。${thresholdText}。${professionalRelation}，区间排除了达到该阈值的目标方向改善；这不构成“效应为零”或“等效”的证明。`,
        plain: `目前没有证据表明改善大到超过预设门槛。不过，小于门槛的改善、没有变化或朝相反方向变化仍有可能；这不等于证明完全无效。`,
      };
    }
  }

  if (category === 'not_enough_evidence') {
    const crossesThreshold = direction === 'increase'
      ? lower <= threshold && upper >= threshold
      : lower <= -threshold && upper >= -threshold;
    const professionalResult = crossesThreshold
      ? '置信区间跨过预设阈值，既不能确认改善超过该标准，也不能排除这种可能。'
      : '当前保存的裁决为证据不足；不能仅凭点估计或 p 值把结果解释为达到或未达到实际意义标准。';
    return {
      professional: `${estimateText}${intervalText}。${thresholdText}。${professionalResult}`,
      plain: '目前的数据还不能给出明确答案：既不能确认效果达到了你设定的门槛，也不能把它当成完全没有效果。',
    };
  }

  return {
    professional: `${estimateText}${intervalText}。${thresholdText}。保存的裁决类别与上述数值关系需要复核，请查看完整裁决记录。`,
    plain: '这条记录的结论和统计数字可能对不上，先查看完整裁决记录并复核后再引用。',
  };
}

function appendDecisionExplanation(parent, title, text, variant) {
  const block = element('section', `decision-explanation ${variant}`);
  block.append(element('h3', '', title), element('p', '', text));
  parent.append(block);
}

async function getJson(url, signal) {
  const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', signal });
  let value;
  try { value = await response.json(); } catch { value = null; }
  if (!response.ok) {
    const error = new Error(value?.error || `请求失败（${response.status}）`);
    error.statusCode = response.status;
    throw error;
  }
  return value;
}

function errorDiagnostic(error) {
  if (Number.isInteger(error?.statusCode) && error.statusCode >= 100 && error.statusCode <= 599) return `HTTP ${error.statusCode}`;
  if (typeof error?.code === 'string' && /^[A-Z0-9_-]{1,40}$/u.test(error.code)) return error.code;
  if (error?.name === 'TypeError') return '网络连接未完成';
  return '本机请求未完成';
}

function dashboardErrorMessage(error, context) {
  const status = error?.statusCode;
  if (status === 403) return '页面请求未通过本机校验。请从 start.bat 打开的工作台页面访问，然后刷新。';
  if (status === 404 && context === 'run') return '没有找到这条运行记录。它可能已被清理，请从左侧选择其他记录。';
  if (status === 400) return '请求信息不完整或已失效。请刷新工作台，再从左侧重新选择记录。';
  if (status >= 500) return context === 'list'
    ? '本机工作台暂时读不到运行记录。请确认启动窗口仍在运行，再点刷新；仍失败时请把排查信息发给维护者。'
    : '本机工作台暂时读不到这条记录。请点“刷新结果”；仍失败时请把排查信息发给维护者。';
  if (error?.name === 'TypeError') return '无法连接本机工作台。请确认启动窗口没有关闭，然后点刷新。';
  return context === 'list'
    ? '读取运行记录时遇到问题。请点刷新；仍失败时请把排查信息发给维护者。'
    : '暂时无法读取这条记录。请刷新工作台，或从左侧重新选择记录。';
}

function showErrorDiagnostic(error) {
  const details = byId('error-diagnostic');
  if (!details) return;
  byId('error-diagnostic-text').textContent = errorDiagnostic(error);
  details.hidden = false;
}

function clearErrorDiagnostic() {
  const details = byId('error-diagnostic');
  if (!details) return;
  details.hidden = true;
  byId('error-diagnostic-text').textContent = '';
}

function runStateLabel(state) { return stateLabels[state] || state || '未知状态'; }
function renderRunList() {
  const list = byId('run-list');
  const focusedRunId = document.activeElement?.closest?.('.run-item')?.dataset.runId;
  list.replaceChildren();
  for (const run of runSummaries) {
    const button = element('button', `run-item${run.run_id === selectedRunId ? ' is-selected' : ''}`);
    button.type = 'button';
    button.dataset.runId = run.run_id;
    button.setAttribute('aria-current', run.run_id === selectedRunId ? 'page' : 'false');
    button.append(element('span', 'run-item-state', runStateLabel(run.state)));
    button.append(element('strong', 'run-item-name', run.file_name || '未命名数据文件'));
    const meta = [];
    if (run.design) meta.push(designLabels[run.design] || run.design);
    if (run.updated_at) meta.push(safeDate(run.updated_at));
    button.append(element('span', 'run-item-meta', meta.join(' · ') || run.run_id));
    button.addEventListener('click', () => selectRun(run.run_id, { focusOnError: true }));
    list.append(button);
  }
  if (focusedRunId) {
    const replacement = Array.from(list.querySelectorAll('.run-item')).find((button) => button.dataset.runId === focusedRunId);
    replacement?.focus({ preventScroll: true });
  }
  byId('load-more').hidden = !hasMore;
  if (runSummaries.length) {
    setTextIfChanged(byId('run-list-status'), `已载入 ${runSummaries.length} 条运行记录`);
  }
}

async function loadRuns({ append = false, announce = true } = {}) {
  if (listBusy) return;
  listBusy = true;
  const status = byId('run-list-status');
  if (!append && !runSummaries.length && announce) setTextIfChanged(status, '正在读取运行记录…');
  byId('load-more').disabled = true;
  try {
    const offset = append ? nextOffset : 0;
    const result = await getJson(`/api/runs?limit=50&offset=${offset}`);
    listErrorActive = false;
    const fresh = Array.isArray(result?.runs) ? result.runs : [];
    runSummaries = append ? [...runSummaries, ...fresh] : fresh;
    nextOffset = Number.isInteger(result?.next_offset) ? result.next_offset : runSummaries.length;
    hasMore = Boolean(result?.has_more) && Number.isInteger(result?.next_offset) && result.next_offset <= 10_000;
    renderRunList();
    if (!runSummaries.length) setTextIfChanged(status, '还没有保存的分析运行');
    if (!selectedRunId && runSummaries.length) {
      const requested = new URLSearchParams(location.search).get('run_id');
      const initial = RUN_ID.test(requested || '') ? requested : runSummaries[0].run_id;
      await selectRun(initial, { updateUrl: false, announce: true });
    }
    if (selectedRunId && !runSummaries.some((run) => run.run_id === selectedRunId)) {
      const current = selectedSnapshot?.run_id === selectedRunId ? selectedSnapshot : null;
      runSummaries.unshift({ run_id: selectedRunId, state: current?.state || 'not_found', file_name: current?.analysis?.file_name || current?.run_id || '当前运行记录' });
      renderRunList();
    }
  } catch (error) {
    if (announce || !listErrorActive) {
      setTextIfChanged(status, `${dashboardErrorMessage(error, 'list')}（排查信息：${errorDiagnostic(error)}）`);
    }
    listErrorActive = true;
  } finally {
    listBusy = false;
    byId('load-more').disabled = false;
  }
}

function updateUrl(runId) {
  const url = new URL(location.href);
  url.searchParams.set('run_id', runId);
  history.replaceState(null, '', url);
}

async function selectRun(runId, { updateUrl: shouldUpdateUrl = true, announce = true, focusOnError = false } = {}) {
  if (!RUN_ID.test(runId)) return;
  const changedRun = selectedRunId !== runId;
  selectedRunId = runId;
  if (changedRun) selectedSnapshot = null;
  if (shouldUpdateUrl) updateUrl(runId);
  renderRunList();
  byId('empty-state').hidden = true;
  byId('result-view').hidden = false;
  byId('run-title').textContent = '正在读取裁决记录…';
  byId('run-subtitle').textContent = runId;
  byId('state-chip').textContent = '读取中';
  clearErrorDiagnostic();
  if (announce) announceStatus('正在读取所选运行记录。');
  if (snapshotController) snapshotController.abort();
  snapshotController = new AbortController();
  try {
    const snapshot = await getJson(`/api/runs/${runId}`, snapshotController.signal);
    if (selectedRunId !== runId) return;
    selectedSnapshot = snapshot;
    renderSnapshot(snapshot);
    if (detailErrorActive) announceStatus('工作台连接已恢复，裁决记录已更新。');
    else if (announce) announceStatus(`已载入“${byId('run-title').textContent}”的裁决记录。`);
    detailErrorActive = false;
  } catch (error) {
    if (error?.name === 'AbortError') return;
    if (selectedRunId !== runId) return;
    byId('live-state').classList.add('has-error');
    byId('live-state-label').textContent = '读取失败';
    byId('run-title').textContent = '暂时无法读取这条运行记录';
    byId('run-subtitle').textContent = dashboardErrorMessage(error, 'run');
    byId('state-chip').textContent = '读取失败';
    showErrorDiagnostic(error);
    if (focusOnError) byId('run-title').focus({ preventScroll: true });
    if (!detailErrorActive) announceStatus(`读取裁决记录失败。${dashboardErrorMessage(error, 'run')}`);
    detailErrorActive = true;
  }
}

function renderSnapshot(snapshot) {
  const profile = snapshot?.profile;
  const request = snapshot?.request;
  const analysis = snapshot?.analysis;
  const verdict = snapshot?.verdict;
  const run = runSummaries.find((item) => item.run_id === snapshot?.run_id);
  const fileName = run?.file_name || analysis?.file_name || '已保存的分析运行';
  byId('state-chip').textContent = runStateLabel(snapshot?.state);
  byId('run-title').textContent = fileName;
  const meta = [designLabels[profile?.design || analysis?.design] || profile?.design || analysis?.design || '设计待确认'];
  if (analysis?.method_id) meta.push(`方法：${analysis.method_id}`);
  byId('run-subtitle').textContent = meta.join(' · ');
  byId('run-updated').textContent = run?.updated_at ? `最近更新 ${safeDate(run.updated_at)}` : '';
  byId('live-state').classList.remove('has-error');
  byId('live-state-label').textContent = '本地实时数据';
  clearErrorDiagnostic();
  byId('copy-run-id').dataset.runId = snapshot?.run_id || '';
  const copyStatus = byId('copy-run-status');
  if (copyStatus.dataset.runId !== (snapshot?.run_id || '')) {
    copyStatus.dataset.runId = snapshot?.run_id || '';
    copyStatus.textContent = '';
  }
  byId('export-report').disabled = !analysis;
  renderProgress(snapshot);
  renderSummary(profile, request, analysis, verdict);
  renderProfile(profile, request, analysis);
  renderDecision(snapshot, request, analysis, verdict);
  renderAnalysis(analysis, request);
  renderChart(analysis, request);
  byId('refresh-time').textContent = `上次刷新 ${new Date().toLocaleTimeString('zh-CN')}`;
}

function renderProgress(snapshot) {
  const card = byId('progress-card');
  const state = snapshot?.state;
  if (state === 'complete') { card.hidden = true; card.replaceChildren(); return; }
  card.hidden = false;
  card.replaceChildren();
  const labels = [
    ['数据画像', Boolean(snapshot?.profile)],
    ['分析计划', Boolean(snapshot?.request)],
    ['统计计算', Boolean(snapshot?.analysis)],
    ['证据裁决', Boolean(snapshot?.verdict)],
  ];
  const row = element('div', 'progress-steps');
  labels.forEach(([label, done], index) => {
    const step = element('div', `progress-step${done ? ' is-done' : ''}`);
    step.append(element('span', 'step-number', done ? '✓' : String(index + 1).padStart(2, '0')));
    step.append(element('span', '', label));
    row.append(step);
  });
  card.append(element('p', 'eyebrow', 'RUN PROGRESS'), row);
  const message = state === 'analyzed'
    ? '统计计算已保存，等待 Agent 根据预设阈值保存证据裁决。'
    : state === 'planned'
      ? '分析计划已保存，等待统计计算。'
      : state === 'profiled'
        ? '数据画像已保存，等待确认研究问题、方向和实际意义阈值。'
        : state === 'invalid_artifact'
          ? '这条运行包含无法验证的记录文件，请在对话中查看工具诊断。'
          : '运行记录尚未完整；完成后，本页会自动更新。';
  card.append(element('p', 'progress-message', message));
}

function summaryCard(label, value, detail = '', accent = '') {
  const card = element('article', `metric-card${accent ? ` ${accent}` : ''}`);
  card.append(element('span', 'metric-label', label));
  card.append(element('strong', 'metric-value', value));
  if (detail) card.append(element('span', 'metric-detail', detail));
  return card;
}

function renderSummary(profile, request, analysis, verdict) {
  const grid = byId('summary-grid');
  grid.replaceChildren();
  if (!analysis) {
    grid.append(summaryCard('有效样本', profile ? (profile.complete_pair_count ?? profile.row_count ?? '—') : '—', profile?.design ? (designLabels[profile.design] || profile.design) : '等待数据画像'));
    grid.append(summaryCard('分析状态', request ? '待统计' : '待计划', request ? '分析计划已保存' : '尚未保存分析计划'));
    grid.append(summaryCard('证据裁决', verdict ? (verdictLabels[verdict.category] || verdict.category) : '等待统计', '统计完成后显示区间与实际意义判断'));
    return;
  }
  const estimate = analysis.mean_difference_after_minus_before;
  const ci = analysis.mean_difference_ci;
  const binary = isBinaryOutcome(request, analysis);
  const ciText = intervalFmt(ci, request, analysis);
  const n = analysis.n_complete_pairs ?? analysis.n_before ?? analysis.n_rows ?? '—';
  grid.append(summaryCard('纳入分析', String(n), `设计：${designLabels[analysis.design] || analysis.design || '未提供'}`));
  grid.append(summaryCard(binary ? '风险差' : '平均变化', differenceFmt(estimate, request, analysis), `${Math.round((analysis.confidence_level || 0.95) * 100)}% CI ${ciText}`, 'metric-accent'));
  grid.append(summaryCard('统计证据', `p ${pFmt(analysis.p_value)}`, binary ? `风险差：${differenceFmt(analysis.effect_size, request, analysis)}` : `${analysis.effect_size_name || '效应量'}：${fmt(analysis.effect_size)}`));
  grid.append(summaryCard('裁决状态', verdict ? (verdictLabels[verdict.category] || verdict.category) : '等待裁决', request && finite(request.meaningful_improvement_threshold) ? `实际意义阈值 ${thresholdFmt(request.meaningful_improvement_threshold, request, analysis)}` : '尚无预设实际意义阈值', verdict ? 'metric-verdict' : ''));
}

function cardHeading(kicker, title, description = '') {
  const heading = element('div', 'section-heading');
  const copy = element('div');
  copy.append(element('p', 'eyebrow', kicker), element('h2', '', title));
  if (description) copy.append(element('p', 'section-description', description));
  heading.append(copy);
  return heading;
}

function addKeyValue(parent, label, value) {
  const item = element('div', 'detail-row');
  item.append(element('span', '', label), element('strong', '', value === undefined || value === null || value === '' ? '未提供' : String(value)));
  parent.append(item);
}

function renderImportProvenance(card, profile) {
  const provenance = profile?.import_provenance;
  if (!provenance || typeof provenance !== 'object') return;
  const section = element('section', 'group-analysis-section import-provenance');
  section.append(element('h3', '', '数据转换来源'));
  const transformation = provenance.transformation;
  if (provenance.input_mode === 'controlled_pre_post' && transformation) {
    section.append(element('p', '', '转换方法：两组两时点变化分数差异（先计算每个单位的随访−基线，再比较干预组与对照组的平均变化）。'));
    section.append(element('p', '', `组别：干预组 ${transformation.intervention_group || '未提供'}，对照组 ${transformation.control_group || '未提供'}；时间点：基线 ${transformation.baseline_time || '未提供'}，随访 ${transformation.followup_time || '未提供'}。`));
    section.append(element('p', '', `配对单位列：${transformation.unit_column || '未提供'} · 缺失变化单位：${fmt(transformation.incomplete_unit_count, 0)}。`));
    section.append(element('p', 'group-analysis-note', '这估计的是两组平均变化的差异，不是 ANCOVA 或混合效应模型。非随机研究的因果解释还需要平行趋势等假设；本工具不会检验或证明这些假设。'));
  } else {
    const modeLabel = provenance.input_mode === 'two_files' ? '两份 CSV 合并为长表'
      : provenance.input_mode === 'wide' ? '宽表转换为长表' : `其他转换（${provenance.input_mode || '方式未记录'}）`;
    section.append(element('p', '', `转换方法：${modeLabel}。转换记录包含源文件哈希；画像时已核对源文件未发生变化。`));
    if (Number.isInteger(provenance.before_rows) && Number.isInteger(provenance.after_rows)) {
      const sources = Array.isArray(provenance.source_files) ? provenance.source_files : [];
      const structuralRows = sources.reduce((sum, source) => sum + (Number.isInteger(source.structural_tail_rows) ? source.structural_tail_rows : 0), 0);
      section.append(element('p', '', `来源行数：${provenance.before_rows} + ${provenance.after_rows}；结构性尾部空位：${structuralRows} 行。`));
    }
  }
  const sources = Array.isArray(provenance.source_files) ? provenance.source_files : [];
  for (const source of sources) {
    const fileName = String(source?.path || '未知文件').split(/[\\/]/u).pop();
    const group = source?.group ? ` · 组别 ${source.group}` : '';
    section.append(element('p', 'import-source', `来源${group}：${fileName} · SHA-256 ${source?.sha256 || '未提供'}`));
  }
  card.append(section);
}

function renderProfile(profile, request, analysis) {
  const card = byId('profile-card');
  card.replaceChildren(cardHeading('DATA QUALITY', '数据画像', '用于复核纳入情况和数据结构'));
  if (!profile) {
    appendParagraph(card, '尚未保存数据画像。');
    return;
  }
  const details = element('div', 'detail-list');
  addKeyValue(details, '研究设计', designLabels[profile.design] || profile.design);
  addKeyValue(details, '数据布局', profile.data_layout === 'long' ? '长表' : '宽表');
  addKeyValue(details, '配对依据', profile.pairing_basis === 'key' ? `配对键 ${profile.pairing_key || '未提供'}` : profile.pairing_basis || '不适用');
  addKeyValue(details, '记录行数', profile.row_count);
  addKeyValue(details, '完整配对 / 可用样本', profile.complete_pair_count ?? analysis?.n_complete_pairs ?? '未提供');
  addKeyValue(details, '缺失值', `前/组 1：${profile.before_missing_count ?? '—'} · 后/组 2：${profile.after_missing_count ?? '—'}`);
  addKeyValue(details, '非数值单元格', `前/组 1：${profile.before_non_numeric_count ?? '—'} · 后/组 2：${profile.after_non_numeric_count ?? '—'}`);
  card.append(details);
  if ((profile.group_summaries?.length || 0) > 2) {
    appendGroupTable(card, '独立组检查', ['组别', '有效数值', '缺失', '非数值'], profile.group_summaries.map((group) => [group.label, group.numeric_count, group.missing_count, group.non_numeric_count]));
  }
  appendList(card, '数据质量问题', profile.issues, 'text-list issue-list');
  appendList(card, '注意事项', profile.warnings, 'text-list warning-list');
  renderImportProvenance(card, profile);
  if (request) {
    const plan = element('div', 'plan-strip');
    plan.append(element('span', 'eyebrow', '已保存的分析计划'));
    plan.append(element('p', '', `${request.outcome_name || '主要结局'} · 改善方向：${request.improvement_direction === 'decrease' ? '下降' : request.improvement_direction === 'increase' ? '上升' : '未提供'} · 阈值：${thresholdFmt(request.meaningful_improvement_threshold, request, snapshot.analysis)}`));
    card.append(plan);
  }
}

function renderDecision(snapshot, request, analysis, verdict) {
  const card = byId('decision-card');
  card.replaceChildren();
  card.append(cardHeading('EVIDENCE VERDICT', '数据裁决', '先看统计规则下的专业结论，再看通俗解释；两种说法都依据下方的区间和阈值。'));
  if (!analysis) {
    card.append(element('div', 'decision-empty', '统计完成后，这里会根据置信区间和预设阈值生成专业解释与通俗说明。'));
    return;
  }
  const explanations = decisionInterpretations(request, analysis, verdict);
  if (!verdict) {
    card.append(element('span', 'decision-category pending', '尚未保存裁决'));
  } else {
    const category = element('span', `decision-category ${verdict.category || ''}`, verdictLabels[verdict.category] || verdict.category || '裁决已保存');
    card.append(category);
  }
  const explanationGrid = element('div', 'decision-explanations');
  appendDecisionExplanation(explanationGrid, '专业解释', explanations.professional, 'professional-explanation');
  appendDecisionExplanation(explanationGrid, '通俗说明', explanations.plain, 'plain-explanation');
  card.append(explanationGrid);
  if (verdict) {
    appendList(card, '裁决依据', verdict.reasons, 'text-list');
    appendList(card, '研究局限', verdict.limitations, 'text-list warning-list');
    if (verdict.next_step) {
      const next = element('div', 'next-step');
      next.append(element('span', 'eyebrow', '建议下一步'), element('p', '', verdict.next_step));
      card.append(next);
    }
    if (verdict.summary) {
      const record = element('details', 'decision-record');
      record.append(element('summary', '', '查看 Agent 保存的裁决摘要'));
      appendParagraph(record, verdict.summary, 'decision-record-summary');
      card.append(record);
    }
  } else {
    appendParagraph(card, '统计结果已保存。请让对话中的 Agent 按照预先确认的阈值完成裁决，然后刷新本页。', 'decision-summary');
  }
  const ci = analysis.mean_difference_ci;
  const threshold = request?.meaningful_improvement_threshold;
  if (Array.isArray(ci) && ci.length === 2 && finite(threshold)) {
    const thresholdInObservedDirection = request.improvement_direction === 'decrease' ? -threshold : threshold;
    const lower = Math.min(ci[0], ci[1]);
    const upper = Math.max(ci[0], ci[1]);
    const relation = request.improvement_direction === 'decrease'
      ? upper < thresholdInObservedDirection ? '整体超过下降阈值' : lower > thresholdInObservedDirection ? '区间整体未达到下降阈值' : '区间跨越下降阈值'
      : lower > thresholdInObservedDirection ? '整体超过上升阈值' : upper < thresholdInObservedDirection ? '区间整体未达到上升阈值' : '区间跨越上升阈值';
    const compare = element('div', 'threshold-compare');
    compare.append(element('span', 'eyebrow', '数字依据'), element('strong', '', relation));
    compare.append(element('span', '', `${Math.round((analysis.confidence_level || 0.95) * 100)}% 置信区间 ${intervalFmt([lower, upper], request, analysis)} · 预设阈值 ${thresholdFmt(threshold, request, analysis)}`));
    compare.append(element('span', 'threshold-note', '统计显著性和实际意义回答不同问题；本裁决依据置信区间与预设阈值的关系，不单凭 p 值决定。'));
    card.append(compare);
  }
  if (snapshot?.state === 'complete' && verdict?.saved_at) appendParagraph(card, `保存时间：${safeDate(verdict.saved_at)}`, 'saved-at');
}

function appendGroupTable(parent, title, headers, rows) {
  const section = element('section', 'group-analysis-section');
  section.append(element('h3', '', title));
  const table = element('table', 'group-analysis-table');
  table.append(element('caption', 'sr-only', title));
  const head = element('thead');
  const headerRow = element('tr');
  for (const label of headers) {
    const header = element('th', '', label);
    header.scope = 'col';
    headerRow.append(header);
  }
  head.append(headerRow);
  table.append(head);
  const body = element('tbody');
  for (const row of rows) {
    const tr = element('tr');
    row.forEach((value, index) => {
      if (index === 0) {
        const rowHeader = element('th', '', String(value));
        rowHeader.scope = 'row';
        tr.append(rowHeader);
      } else {
        tr.append(element('td', '', String(value)));
      }
    });
    body.append(tr);
  }
  table.append(body);
  const scrollRegion = element('div', 'table-scroll');
  if (headers.length > 4) {
    scrollRegion.tabIndex = 0;
    scrollRegion.setAttribute('role', 'region');
    scrollRegion.setAttribute('aria-label', `${title}，表格可横向滚动`);
  }
  scrollRegion.append(table);
  section.append(scrollRegion);
  parent.append(section);
}

function renderGroupAnalysis(parent, groupAnalysis, request) {
  if (!groupAnalysis) return;
  const omnibus = groupAnalysis.omnibus;
  const primary = groupAnalysis.primary_contrast;
  const section = element('section', 'group-analysis-section');
  section.append(element('h3', '', '多组总体检验与校正比较'));
  section.append(element('p', '', `Welch 单因素方差分析：F(${fmt(omnibus.df_numerator)}, ${fmt(omnibus.df_denominator, 2)}) = ${fmt(omnibus.statistic, 3)}，p ${pFmt(omnibus.p_value)}。`));
  section.append(element('p', '', `主比较：${primary.comparison_group} − ${primary.reference_group} = ${fmt(primary.mean_difference)}${unit(request)}；Holm 校正 p ${pFmt(primary.p_value_holm)}；Bonferroni 同时置信区间 [${fmt(primary.confidence_interval[0])}, ${fmt(primary.confidence_interval[1])}]${unit(request)}。`));
  parent.append(section);
  appendGroupTable(parent, '各组描述统计', ['组别', '有效 n', '缺失', '均值', '标准差'], groupAnalysis.groups.map((group) => [group.label, group.n, group.missing, fmt(group.mean), fmt(group.standard_deviation)]));
  appendGroupTable(parent, '所有两两比较（差值 = 组 2 − 组 1）', ['比较', '均值差', 'Welch t', 'df', '原始 p', 'Holm 校正 p', 'Bonferroni 同时区间'], groupAnalysis.pairwise_comparisons.map((item) => [`${item.group_2} − ${item.group_1}`, fmt(item.mean_difference), fmt(item.statistic, 3), fmt(item.degrees_of_freedom, 2), pFmt(item.p_value), pFmt(item.p_value_holm), `[${fmt(item.confidence_interval[0])}, ${fmt(item.confidence_interval[1])}]`]));
  appendParagraph(parent, `多重比较方法：${groupAnalysis.multiplicity.p_value_method}；置信区间：${groupAnalysis.multiplicity.confidence_interval_method}。整体检验用于判断是否存在组间差异；实际意义裁决使用预先选定主比较的同时置信区间与阈值对照。`, 'group-analysis-note');
}

function renderSupplementaryStatistics(card, analysis, request) {
  const standardized = analysis.standardized_effect;
  if (standardized) {
    const section = element('section', 'group-analysis-section');
    section.append(element('h3', '', '标准化效应量补充（Hedges g）'));
    const interval = standardized.confidence_interval;
    const validInterval = Array.isArray(interval) && interval.length === 2 && interval.every(finite);
    if (finite(standardized.hedges_g) && validInterval) {
      const confidence = Math.round((1 - (finite(analysis.alpha) ? analysis.alpha : 0.05)) * 100);
      section.append(element('p', '', `Hedges g = ${fmt(standardized.hedges_g)}；${confidence}% 近似置信区间 [${fmt(interval[0])}, ${fmt(interval[1])}]。`));
      section.append(element('p', 'group-analysis-note', '该标准化效应量便于跨量表比较；区间使用正态近似，属于补充摘要。是否达到实际意义标准仍依据原始单位的均值差区间与预设阈值判断。'));
    } else {
      const reason = standardized.method === 'undefined_zero_standardizer'
        ? '标准化分母为零或效应量无法定义。'
        : standardized.method === 'not_estimable_small_df'
          ? '可用自由度太小，无法估计该效应量。'
          : '当前记录没有可用的有限效应量区间。';
      section.append(element('p', '', reason));
    }
    card.append(section);
  }

  if (analysis.missing_sensitivity) {
    const item = analysis.missing_sensitivity;
    const section = element('section', 'group-analysis-section');
    section.append(element('h3', '', '缺失值的量程界限敏感性'));
    section.append(element('p', '', `在用户预先提供的结局量程 [${fmt(item.scale_minimum)}, ${fmt(item.scale_maximum)}]${unit(request)} 内，将缺失值分别放在最不利和最有利端点后，均值差界限为 [${fmt(item.lower_bound)}, ${fmt(item.upper_bound)}]${unit(request)}。`));
    section.append(element('p', '', `涉及 ${fmt(item.missing_measurement_count, 0)} 个缺失测量值。`));
    section.append(element('p', 'group-analysis-note', '这是量程端点下的确定性极端界限，不是置信区间、插补结果或缺失机制分析；它不自动替代主分析，也不自动改变裁决。'));
    card.append(section);
  }

  if (analysis.distribution_diagnostics?.length) {
    const labelFor = (id) => id === 'before' ? analysis.before_column || '前测 / 参考组'
      : id === 'after' ? analysis.after_column || '后测 / 比较组'
        : id === 'difference' ? '配对差值' : id || '未标记序列';
    appendGroupTable(card, '分布与异常值描述诊断', ['序列', 'n', '最小值', '最大值', 'IQR 下围栏', 'IQR 上围栏', '围栏外计数', '偏度'], analysis.distribution_diagnostics.map((item) => [
      labelFor(item.series_id), fmt(item.n, 0), fmt(item.minimum), fmt(item.maximum), fmt(item.iqr_lower_fence), fmt(item.iqr_upper_fence), fmt(item.outlier_count, 0), fmt(item.moment_skewness),
    ]));
    appendParagraph(card, 'IQR 围栏外计数和偏度是描述性诊断，不是正式正态性检验；系统不会据此自动删除观测或切换主分析方法。', 'group-analysis-note');
  }
}

function renderAnalysis(analysis, request) {
  const card = byId('analysis-card');
  card.replaceChildren(cardHeading('STATISTICAL ANALYSIS', '统计结果', '查看主分析估计、区间和敏感性分析'));
  if (!analysis) {
    appendParagraph(card, '统计计算尚未完成。');
    return;
  }
  const metrics = element('div', 'analysis-metrics');
  const binary = isBinaryOutcome(request, analysis);
  addKeyValue(metrics, binary ? '参考组事件率' : analysis.design === 'paired' ? '前测均值' : analysis.group_analysis?.primary_contrast?.reference_group || '组 1 均值', binary ? rateFmt(analysis.mean_before) : `${fmt(analysis.mean_before)}${unit(request)}`);
  addKeyValue(metrics, binary ? '比较组事件率' : analysis.design === 'paired' ? '后测均值' : analysis.group_analysis?.primary_contrast?.comparison_group || '组 2 均值', binary ? rateFmt(analysis.mean_after) : `${fmt(analysis.mean_after)}${unit(request)}`);
  addKeyValue(metrics, estimateLabel(request, analysis), differenceFmt(analysis.mean_difference_after_minus_before, request, analysis));
  const ci = analysis.mean_difference_ci;
  addKeyValue(metrics, `${Math.round((analysis.confidence_level || 0.95) * 100)}% 置信区间`, intervalFmt(ci, request, analysis));
  addKeyValue(metrics, '检验方法', binary ? 'Fisher 精确检验' : `${fmt(analysis.statistic)} / ${fmt(analysis.degrees_of_freedom, 2)}`);
  addKeyValue(metrics, '双侧 p 值', pFmt(analysis.p_value));
  addKeyValue(metrics, binary ? '风险差（比例）' : analysis.effect_size_name || '效应量', binary ? differenceFmt(analysis.effect_size, request, analysis) : fmt(analysis.effect_size));
  addKeyValue(metrics, '分析方法', analysis.method_id || '未提供');
  card.append(metrics);
  renderGroupAnalysis(card, analysis.group_analysis, request);
  renderSupplementaryStatistics(card, analysis, request);
  if (analysis.notes?.length) appendList(card, '方法说明', analysis.notes, 'text-list');
  if (analysis.sensitivity_analyses?.length) {
    const sensitivity = element('div', 'sensitivity-list');
    sensitivity.append(element('h3', '', '敏感性分析'));
    for (const item of analysis.sensitivity_analyses) {
      const row = element('div', 'sensitivity-row');
      row.append(element('strong', '', item.method_label || item.method_id || '敏感性分析'));
      row.append(element('span', '', `p ${pFmt(item.p_value)} · n ${item.n ?? '—'}`));
      if (item.interpretation) row.append(element('p', '', item.interpretation));
      sensitivity.append(row);
    }
    card.append(sensitivity);
  }
}

function chartLabel(seriesId, analysis) {
  if (seriesId === 'before') return analysis?.before_column || '组 1 / 前';
  if (seriesId === 'after') return analysis?.after_column || '组 2 / 后';
  if (seriesId === 'difference') return '配对差值';
  return seriesId;
}

function addLegend(parent, items) {
  const legend = element('div', 'chart-legend');
  for (const item of items) {
    const entry = element('span', 'legend-entry');
    const swatch = element('i', `legend-swatch swatch-${item.id}`);
    entry.append(swatch, element('span', '', item.label));
    legend.append(entry);
  }
  parent.append(legend);
}

function numericDomain(values) {
  const finiteValues = values.filter(finite);
  if (!finiteValues.length) return null;
  let min = Math.min(...finiteValues);
  let max = Math.max(...finiteValues);
  if (min === max) { min -= 1; max += 1; }
  const pad = Math.max((max - min) * 0.15, Math.max(Math.abs(min), Math.abs(max), 1) * 0.05);
  return [min - pad, max + pad];
}

function renderEstimateChart(target, analysis, request) {
  const ci = analysis?.mean_difference_ci;
  const estimate = analysis?.mean_difference_after_minus_before;
  if (!Array.isArray(ci) || ci.length !== 2 || !ci.every(finite) || !finite(estimate)) {
    target.append(element('p', 'chart-empty', `这条运行没有可绘制的${estimateLabel(request, analysis)}置信区间。`));
    return;
  }
  const scale = isBinaryOutcome(request, analysis) ? 100 : 1;
  const low = Math.min(...ci) * scale;
  const high = Math.max(...ci) * scale;
  const estimateShown = estimate * scale;
  const threshold = finite(request?.meaningful_improvement_threshold)
    ? (request.improvement_direction === 'decrease' ? -request.meaningful_improvement_threshold : request.meaningful_improvement_threshold) : null;
  const thresholdShown = threshold === null ? null : threshold * scale;
  const domain = numericDomain([0, low, high, estimateShown, thresholdShown].filter(finite));
  const x = (value) => 64 + ((value - domain[0]) / (domain[1] - domain[0])) * 600;
  const thresholdDescription = threshold === null ? '未记录实际意义阈值' : `实际意义阈值 ${thresholdFmt(threshold, request, analysis)}`;
  const svg = svgElement('svg', { viewBox: '0 0 720 210', role: 'img', 'aria-describedby': 'estimate-chart-caption', 'aria-label': `${estimateLabel(request, analysis)} ${differenceFmt(estimate, request, analysis)}，置信区间 ${intervalFmt(ci, request, analysis)}，${thresholdDescription}` });
  svg.append(svgElement('text', { x: 64, y: 26, class: 'chart-title' }, `${Math.round((analysis.confidence_level || 0.95) * 100)}% 置信区间与预设阈值`));
  svg.append(svgElement('line', { x1: 64, y1: 112, x2: 664, y2: 112, class: 'chart-track' }));
  svg.append(svgElement('line', { x1: x(0), y1: 55, x2: x(0), y2: 145, class: 'chart-zero' }));
  if (thresholdShown !== null) svg.append(svgElement('line', { x1: x(thresholdShown), y1: 48, x2: x(thresholdShown), y2: 150, class: 'chart-threshold' }));
  svg.append(svgElement('line', { x1: x(low), y1: 112, x2: x(high), y2: 112, class: 'chart-interval' }));
  svg.append(svgElement('circle', { cx: x(estimateShown), cy: 112, r: 8, class: 'chart-estimate' }));
  svg.append(svgElement('text', { x: 64, y: 176, class: 'chart-axis', 'text-anchor': 'start' }, fmt(domain[0], 2)));
  svg.append(svgElement('text', { x: x(0), y: 176, class: 'chart-axis', 'text-anchor': 'middle' }, '0'));
  svg.append(svgElement('text', { x: 664, y: 176, class: 'chart-axis', 'text-anchor': 'end' }, fmt(domain[1], 2)));
  target.append(svg);
  const legend = [{ id: 'estimate', label: estimateLabel(request, analysis) }, { id: 'interval', label: '置信区间' }];
  if (threshold !== null) legend.push({ id: 'threshold', label: `实际意义界线 ${thresholdFmt(threshold, request, analysis)}` });
  addLegend(target, legend);
  const caption = element('p', 'chart-caption', `估计值 ${differenceFmt(estimate, request, analysis)} · 区间 ${intervalFmt(ci, request, analysis)} · ${thresholdDescription}`);
  caption.id = 'estimate-chart-caption';
  target.append(caption);
}

function renderQuartileChart(target, analysis) {
  const rows = analysis?.chart_data?.series_summaries;
  const valid = Array.isArray(rows) ? rows.filter((row) => [row.q1, row.median, row.q3].every(finite)).slice(0, 4) : [];
  if (!valid.length) { target.append(element('p', 'chart-empty', '这条运行没有分位数汇总。')); return; }
  const domain = numericDomain(valid.flatMap((row) => [row.q1, row.median, row.q3]));
  const x = (value) => 230 + ((value - domain[0]) / (domain[1] - domain[0])) * 420;
  const height = 92 + valid.length * 58;
  const seriesDescription = valid.map((row) => `${chartLabel(row.series_id, analysis)}：Q1 ${fmt(row.q1, 2)}，中位数 ${fmt(row.median, 2)}，Q3 ${fmt(row.q3, 2)}`).join('；');
  const svg = svgElement('svg', { viewBox: `0 0 720 ${height}`, role: 'img', 'aria-label': `各组及配对差值的四分位数摘要。${seriesDescription}` });
  svg.append(svgElement('text', { x: 28, y: 26, class: 'chart-title' }, 'Q1 — 中位数 — Q3（R7 线性插值）'));
  valid.forEach((row, index) => {
    const y = 72 + index * 58;
    const colorId = colors[row.series_id] ? row.series_id : index === 0 ? 'before' : index === 1 ? 'after' : 'difference';
    svg.append(svgElement('text', { x: 28, y: y + 4, class: 'chart-row-label' }, chartLabel(row.series_id, analysis)));
    svg.append(svgElement('line', { x1: 230, y1: y, x2: 650, y2: y, class: 'chart-track' }));
    svg.append(svgElement('line', { x1: x(row.q1), y1: y, x2: x(row.q3), y2: y, class: `quartile-band color-${colorId}` }));
    svg.append(svgElement('line', { x1: x(row.median), y1: y - 12, x2: x(row.median), y2: y + 12, class: `quartile-median color-${colorId}` }));
    svg.append(svgElement('text', { x: 230, y: y + 22, class: 'chart-small', 'text-anchor': 'start' }, fmt(row.q1, 2)));
    svg.append(svgElement('text', { x: x(row.median), y: y - 17, class: 'chart-small', 'text-anchor': 'middle' }, fmt(row.median, 2)));
    svg.append(svgElement('text', { x: 650, y: y + 22, class: 'chart-small', 'text-anchor': 'end' }, fmt(row.q3, 2)));
  });
  target.append(svg, element('p', 'chart-caption', '图中只展示四分位数摘要，不绘制参与者级原始观测。'));
  appendGroupTable(target, '图表数值摘要', ['序列', '第一四分位数 Q1', '中位数', '第三四分位数 Q3'], valid.map((row) => [chartLabel(row.series_id, analysis), fmt(row.q1, 2), fmt(row.median, 2), fmt(row.q3, 2)]));
}

function renderFrequencyChart(target, analysis) {
  const histogram = analysis?.chart_data?.histogram;
  const edges = histogram?.edges;
  const series = histogram?.series;
  if (!Array.isArray(edges) || edges.length < 2 || !Array.isArray(series) || !series.length || !edges.every(finite)) {
    target.append(element('p', 'chart-empty', '这条运行没有频数分布汇总。'));
    return;
  }
  const bins = Math.min(edges.length - 1, 24);
  const safeSeries = series.filter((row) => Array.isArray(row.counts)).slice(0, 4);
  const maxCount = Math.max(1, ...safeSeries.flatMap((row) => row.counts.slice(0, bins).filter(finite)));
  const plot = { left: 62, top: 44, width: 590, height: 150 };
  const groupWidth = plot.width / bins;
  const barWidth = groupWidth / Math.max(safeSeries.length + 1, 2);
  const seriesLabels = safeSeries.map((row) => chartLabel(row.series_id, analysis));
  const svg = svgElement('svg', { viewBox: '0 0 720 250', role: 'img', 'aria-label': `按共同区间分箱的观测频数图。${bins} 个区间，范围 ${fmt(edges[0], 2)} 至 ${fmt(edges[bins], 2)}；序列：${seriesLabels.join('、')}。详细频数可展开查看。` });
  svg.append(svgElement('text', { x: 62, y: 24, class: 'chart-title' }, '频数 · 各序列共用分箱边界'));
  svg.append(svgElement('line', { x1: plot.left, y1: plot.top + plot.height, x2: plot.left + plot.width, y2: plot.top + plot.height, class: 'chart-axis-line' }));
  safeSeries.forEach((row, seriesIndex) => {
    const colorId = colors[row.series_id] ? row.series_id : seriesIndex === 0 ? 'before' : seriesIndex === 1 ? 'after' : 'difference';
    row.counts.slice(0, bins).forEach((count, binIndex) => {
      if (!finite(count)) return;
      const height = (count / maxCount) * plot.height;
      const x = plot.left + binIndex * groupWidth + (seriesIndex + 0.5) * barWidth;
      svg.append(svgElement('rect', { x, y: plot.top + plot.height - height, width: Math.max(2, barWidth - 2), height, rx: 3, class: `histogram-bar color-${colorId}` }));
    });
  });
  svg.append(svgElement('text', { x: plot.left, y: 220, class: 'chart-axis', 'text-anchor': 'start' }, fmt(edges[0], 2)));
  svg.append(svgElement('text', { x: plot.left + plot.width / 2, y: 220, class: 'chart-axis', 'text-anchor': 'middle' }, fmt(edges[Math.floor(edges.length / 2)], 2)));
  svg.append(svgElement('text', { x: plot.left + plot.width, y: 220, class: 'chart-axis', 'text-anchor': 'end' }, fmt(edges[bins], 2)));
  target.append(svg);
  addLegend(target, safeSeries.map((row, index) => ({ id: colors[row.series_id] ? row.series_id : index === 0 ? 'before' : index === 1 ? 'after' : 'difference', label: chartLabel(row.series_id, analysis) })));
  target.append(element('p', 'chart-caption', `共 ${bins} 个共同分箱，覆盖 ${fmt(edges[0], 2)} 至 ${fmt(edges[bins], 2)}；下方可查看各区间的聚合频数。`));
  const tableDetails = element('details', 'chart-data-details');
  tableDetails.append(element('summary', '', '查看各区间频数表'));
  const tableHeaders = ['数值区间', ...seriesLabels];
  const tableRows = Array.from({ length: bins }, (_, index) => [
    `${fmt(edges[index], 2)} – ${fmt(edges[index + 1], 2)}`,
    ...safeSeries.map((row) => fmt(row.counts[index], 0)),
  ]);
  appendGroupTable(tableDetails, '聚合频数', tableHeaders, tableRows);
  target.append(tableDetails);
}

function renderChart(analysis, request) {
  const target = byId('chart-content');
  target.replaceChildren();
  if (!analysis) { target.append(element('p', 'chart-empty', '完成统计计算后，这里会展示汇总图表。')); return; }
  if (activeChart === 'quartiles') renderQuartileChart(target, analysis);
  else if (activeChart === 'frequency') renderFrequencyChart(target, analysis);
  else renderEstimateChart(target, analysis, request);
}

function markdownReport(snapshot) {
  const profile = snapshot.profile || {};
  const request = snapshot.request || {};
  const analysis = snapshot.analysis || {};
  const verdict = snapshot.verdict || {};
  const markdownCell = (value) => String(value ?? '').replace(/\|/gu, '\\|').replace(/[\r\n]+/gu, ' ');
  const ci = Array.isArray(analysis.mean_difference_ci) ? analysis.mean_difference_ci.map((value) => fmt(value)).join('–') : '未提供';
  const explanations = decisionInterpretations(request, analysis, verdict);
  const lines = [
    '# 科研证据裁决报告', '', `- 运行 ID：${snapshot.run_id}`,
    `- 研究设计：${designLabels[profile.design || analysis.design] || profile.design || analysis.design || '未提供'}`,
    `- 结局：${request.outcome_name || '未提供'}${request.outcome_unit ? `（${request.outcome_unit}）` : ''}`,
    `- 纳入样本：${analysis.group_analysis ? `${analysis.group_analysis.groups.length} 组；总 N ${analysis.group_analysis.groups.reduce((sum, group) => sum + group.n, 0)}` : (analysis.n_complete_pairs ?? analysis.n_before ?? analysis.n_rows ?? '未提供')}`,
    `- ${analysis.group_analysis ? '主比较均值差' : estimateLabel(request, analysis)}：${differenceFmt(analysis.mean_difference_after_minus_before, request, analysis)}`,
    ...(isBinaryOutcome(request, analysis) ? [`- 参考组事件率：${rateFmt(analysis.mean_before)}；比较组事件率：${rateFmt(analysis.mean_after)}`] : []),
    `- ${analysis.group_analysis ? 'Bonferroni 同时区间' : `${Math.round((analysis.confidence_level || 0.95) * 100)}% CI`}：${intervalFmt(analysis.mean_difference_ci, request, analysis)}`,
    `- ${isBinaryOutcome(request, analysis) ? '检验方法：Fisher 精确检验' : `统计量：${fmt(analysis.statistic)}，df=${fmt(analysis.degrees_of_freedom, 2)}`}，p=${pFmt(analysis.p_value)}${analysis.group_analysis ? '（Holm 校正）' : ''}`,
    `- 效应量：${analysis.effect_size_name || '未提供'} ${isBinaryOutcome(request, analysis) ? differenceFmt(analysis.effect_size, request, analysis) : fmt(analysis.effect_size)}`,
    `- 实际意义阈值：${thresholdFmt(request.meaningful_improvement_threshold, request, analysis)}`,
    `- 裁决：${verdictLabels[verdict.category] || verdict.category || '尚未保存'}`,
    '', '## 专业解释', '', explanations.professional,
    '', '## 通俗说明', '', explanations.plain,
    '', '## 裁决摘要', '', verdict.summary || '尚未保存裁决。', '', '## 裁决依据',
    ...(verdict.reasons || []).map((item) => `- ${item}`), '', '## 局限',
    ...(verdict.limitations || []).map((item) => `- ${item}`), '', '## 下一步', '', verdict.next_step || '未提供', '',
    '本报告基于保存的汇总统计结果；请结合研究设计和数据质量解释，不将观察性前后变化直接表述为因果效果。',
  ];
  const addReportSection = (title, items) => {
    if (items.length) lines.splice(lines.length - 1, 0, '', `## ${title}`, ...items);
  };
  if (profile.import_provenance && typeof profile.import_provenance === 'object') {
    const provenance = profile.import_provenance;
    const sources = Array.isArray(provenance.source_files) ? provenance.source_files : [];
    const items = [];
    if (provenance.input_mode === 'controlled_pre_post' && provenance.transformation) {
      const transformation = provenance.transformation;
      items.push('- 方法：两组两时点变化分数差异（干预组平均变化 − 对照组平均变化）。');
      items.push(`- 组别与时间：干预组 ${markdownCell(transformation.intervention_group)}；对照组 ${markdownCell(transformation.control_group)}；基线 ${markdownCell(transformation.baseline_time)}；随访 ${markdownCell(transformation.followup_time)}。`);
      items.push(`- 配对单位列：${markdownCell(transformation.unit_column)}；缺失变化单位：${fmt(transformation.incomplete_unit_count, 0)}。`);
      items.push('- 因果边界：非随机研究需要有依据的平行趋势等假设；变化分数比较本身不证明因果。');
    } else {
      const modeLabel = provenance.input_mode === 'two_files' ? '两份 CSV 合并为长表'
        : provenance.input_mode === 'wide' ? '宽表转换为长表' : `其他转换（${provenance.input_mode || '方式未记录'}）`;
      items.push(`- 转换方式：${modeLabel}。`);
      const structuralRows = sources.reduce((sum, source) => sum + (Number.isInteger(source.structural_tail_rows) ? source.structural_tail_rows : 0), 0);
      items.push(`- 转换行数：${fmt(provenance.before_rows, 0)} + ${fmt(provenance.after_rows, 0)}；尾部结构空位：${structuralRows}。`);
    }
    for (const source of sources) {
      const fileName = String(source?.path || '').split(/[\\/]/u).pop() || '未知文件';
      items.push(`- 来源${source.group ? `（${markdownCell(source.group)}）` : ''}：${markdownCell(fileName)}；SHA-256：${source.sha256 || '未提供'}`);
    }
    addReportSection('数据转换来源', items);
  }
  if (analysis.missing_sensitivity) {
    const item = analysis.missing_sensitivity;
    addReportSection('缺失值量程界限敏感性', [
      `- 声明量程：${fmt(item.scale_minimum)}–${fmt(item.scale_maximum)} ${request.outcome_unit || ''}`,
      `- 均值差极端界限：[${fmt(item.lower_bound)}, ${fmt(item.upper_bound)}] ${request.outcome_unit || ''}`,
      `- 缺失测量值：${fmt(item.missing_measurement_count, 0)}`,
      '- 说明：这是量程端点下的确定性界限，不是置信区间或插补结果，也不自动改变主分析裁决。',
    ]);
  }
  if (analysis.standardized_effect) {
    const item = analysis.standardized_effect;
    const effectCi = item.confidence_interval;
    const validEffectCi = Array.isArray(effectCi) && effectCi.length === 2 && effectCi.every(finite);
    const confidence = Math.round((1 - (finite(analysis.alpha) ? analysis.alpha : 0.05)) * 100);
    const items = validEffectCi && finite(item.hedges_g)
      ? [`- Hedges g：${fmt(item.hedges_g)}`, `- ${confidence}% 近似置信区间：[${fmt(effectCi[0])}, ${fmt(effectCi[1])}]`, '- 方法：正态近似；该区间只作标准化效应补充，不决定原始单位阈值裁决。']
      : [`- 无法估计 Hedges g 及其区间（${item.method || '原因未记录'}）。`];
    addReportSection('标准化效应量补充', items);
  }
  if (analysis.distribution_diagnostics?.length) {
    const labelFor = (id) => id === 'before' ? analysis.before_column || '前测 / 参考组'
      : id === 'after' ? analysis.after_column || '后测 / 比较组'
        : id === 'difference' ? '配对差值' : id || '未标记序列';
    addReportSection('分布与异常值描述诊断', [
      '| 序列 | n | 最小值 | 最大值 | IQR 下围栏 | IQR 上围栏 | 围栏外计数 | 偏度 |',
      '|---|---:|---:|---:|---:|---:|---:|---:|',
      ...analysis.distribution_diagnostics.map((item) => `| ${markdownCell(labelFor(item.series_id))} | ${fmt(item.n, 0)} | ${fmt(item.minimum)} | ${fmt(item.maximum)} | ${fmt(item.iqr_lower_fence)} | ${fmt(item.iqr_upper_fence)} | ${fmt(item.outlier_count, 0)} | ${fmt(item.moment_skewness)} |`),
      '', 'IQR 围栏外计数和偏度属于描述性诊断，不是正式正态性检验；系统不会据此自动删除观测或切换主分析方法。',
    ]);
  }
  if (analysis.group_analysis) {
    const groups = analysis.group_analysis;
    lines.splice(lines.length - 1, 0,
      '', '## 多组分析',
      `- Welch 总体检验：F(${fmt(groups.omnibus.df_numerator)}, ${fmt(groups.omnibus.df_denominator, 2)}) = ${fmt(groups.omnibus.statistic, 3)}，p=${pFmt(groups.omnibus.p_value)}`,
      `- 主比较：${groups.primary_contrast.comparison_group} − ${groups.primary_contrast.reference_group}，Holm 校正 p=${pFmt(groups.primary_contrast.p_value_holm)}，Bonferroni 同时区间=[${fmt(groups.primary_contrast.confidence_interval[0])}, ${fmt(groups.primary_contrast.confidence_interval[1])}] ${request.outcome_unit || ''}`,
      '', '### 各组描述统计',
      '| 组别 | 有效 n | 缺失 | 均值 | 标准差 |', '|---|---:|---:|---:|---:|',
      ...groups.groups.map((group) => `| ${markdownCell(group.label)} | ${group.n} | ${group.missing} | ${fmt(group.mean)} | ${fmt(group.standard_deviation)} |`),
      '', '### 全部两两比较（差值 = 组 2 − 组 1）',
      '| 比较 | 均值差 | 原始 p | Holm 校正 p | Bonferroni 同时区间 |', '|---|---:|---:|---:|---:|',
      ...groups.pairwise_comparisons.map((item) => `| ${markdownCell(item.group_2)} − ${markdownCell(item.group_1)} | ${fmt(item.mean_difference)} | ${pFmt(item.p_value)} | ${pFmt(item.p_value_holm)} | [${fmt(item.confidence_interval[0])}, ${fmt(item.confidence_interval[1])}] |`),
      '', `多重比较：${groups.multiplicity.p_value_method}；区间：${groups.multiplicity.confidence_interval_method}。`,
    );
  }
  return lines.join('\n');
}

function downloadReport() {
  if (!selectedSnapshot?.analysis) return;
  const file = new Blob([markdownReport(selectedSnapshot)], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(file);
  const link = element('a');
  link.href = url;
  link.download = `evidence-verdict-${selectedSnapshot.run_id}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function copyTextWithFallback(text, returnFocus) {
  if (typeof document.execCommand !== 'function') return false;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.tabIndex = -1;
  field.setAttribute('aria-hidden', 'true');
  field.style.position = 'fixed';
  field.style.top = '0';
  field.style.left = '-10000px';
  field.style.opacity = '0';
  document.body.append(field);
  field.focus({ preventScroll: true });
  field.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { copied = false; }
  field.remove();
  if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  return copied;
}

async function refreshSelected() {
  if (selectedRunId) await selectRun(selectedRunId, { updateUrl: false, announce: true, focusOnError: true });
  await loadRuns();
}

const chartTabs = Array.from(document.querySelectorAll('[data-chart]'));
function activateChartTab(tab, moveFocus = false) {
  activeChart = tab.dataset.chart;
  for (const item of chartTabs) {
    const selected = item === tab;
    item.setAttribute('aria-selected', String(selected));
    item.tabIndex = selected ? 0 : -1;
  }
  byId('chart-content').setAttribute('aria-labelledby', tab.id);
  renderChart(selectedSnapshot?.analysis, selectedSnapshot?.request);
  if (moveFocus) tab.focus();
  announceStatus(`已切换到${tab.textContent.trim()}图表。`);
}

chartTabs.forEach((tab, index) => {
  tab.addEventListener('click', () => activateChartTab(tab));
  tab.addEventListener('keydown', (event) => {
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % chartTabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + chartTabs.length) % chartTabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = chartTabs.length - 1;
    else return;
    event.preventDefault();
    activateChartTab(chartTabs[nextIndex], true);
  });
});
byId('refresh-runs').addEventListener('click', () => loadRuns());
byId('refresh-current').addEventListener('click', refreshSelected);
byId('load-more').addEventListener('click', () => loadRuns({ append: true }));
byId('export-report').addEventListener('click', downloadReport);
byId('copy-run-id').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const runId = button.dataset.runId;
  if (!runId) return;
  const status = byId('copy-run-status');
  let copied = false;
  try {
    const writeText = navigator.clipboard?.writeText?.bind(navigator.clipboard);
    if (writeText) {
      await writeText(runId);
      copied = true;
    } else copied = copyTextWithFallback(runId, button);
  } catch { copied = copyTextWithFallback(runId, button); }
  if (copied) {
    const message = '运行 ID 已复制到剪贴板。';
    status.textContent = '已复制运行 ID';
    announceStatus(message);
    setTimeout(() => { if (status.textContent === '已复制运行 ID') status.textContent = ''; }, 2500);
  } else {
    status.textContent = `复制失败，请手动复制运行 ID：${runId}`;
    announceStatus(`复制失败。请手动复制运行 ID：${runId}`);
  }
});

loadRuns();
setInterval(() => {
  if (selectedRunId && !document.hidden) selectRun(selectedRunId, { updateUrl: false, announce: false });
}, 4000);
setInterval(() => {
  if (!document.hidden) loadRuns({ announce: false });
}, 12000);
