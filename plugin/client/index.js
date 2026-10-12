import { createElement as h, useEffect, useRef, useState } from 'react';

const SERVICE = 'evidence.adjudication';
const UPLOAD_SERVICE = 'evidence.uploadcsv';
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const RUN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function valueText(value) {
  return value === null || value === undefined ? '未提供' : String(value);
}

function numberText(value, digits = 3) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '未提供';
  return value.toLocaleString('zh-CN', { maximumFractionDigits: digits });
}

function CountLine({ label, value }) {
  return h('div', { className: 'rea-count-line' },
    h('span', null, label),
    h('strong', null, valueText(value)),
  );
}

function verdictLabel(category) {
  return ({
    meaningful_improvement_supported: '支持有实际意义的改善',
    no_meaningful_improvement_detected: '未检测到有实际意义的改善',
    not_enough_evidence: '证据不足以裁决',
  })[category] ?? category ?? '尚未保存裁决';
}

function EvidenceInterval({ analysis, request }) {
  const ci = analysis?.mean_difference_ci;
  const estimate = analysis?.mean_difference_after_minus_before;
  if (!Array.isArray(ci) || ci.length !== 2 || !ci.every((value) => typeof value === 'number' && Number.isFinite(value))) return null;

  const low = Math.min(ci[0], ci[1]);
  const high = Math.max(ci[0], ci[1]);
  const hasThreshold = typeof request?.meaningful_improvement_threshold === 'number';
  const threshold = hasThreshold
    ? (request.improvement_direction === 'decrease' ? -request.meaningful_improvement_threshold : request.meaningful_improvement_threshold)
    : null;
  const points = [0, low, high, ...(hasThreshold ? [threshold] : [])];
  const rawMin = Math.min(...points);
  const rawMax = Math.max(...points);
  const pad = Math.max((rawMax - rawMin) * 0.18, Math.max(Math.abs(rawMin), Math.abs(rawMax), 1) * 0.06);
  const min = rawMin - pad;
  const max = rawMax + pad;
  const pct = (value) => Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  const unit = request?.outcome_unit ? ' ' + request.outcome_unit : '';
  const left = pct(low);
  const width = Math.max(1, pct(high) - left);

  return h('div', { className: 'rea-interval-card' },
    h('div', { className: 'rea-interval-heading' },
      h('span', null, analysis.design === 'paired' ? '配对均值变化的置信区间' : '两组均值差的置信区间'),
      h('strong', null, Math.round(analysis.confidence_level * 100) + '% CI'),
    ),
    h('div', { className: 'rea-interval-track', role: 'img', 'aria-label': '置信区间 ' + numberText(low) + ' 至 ' + numberText(high) + unit },
      h('span', { className: 'rea-zero-line', style: { left: pct(0) + '%' } }),
      hasThreshold ? h('span', { className: 'rea-threshold-line', style: { left: pct(threshold) + '%' } }) : null,
      h('span', { className: 'rea-ci-line', style: { left: left + '%', width: width + '%' } }),
      h('span', { className: 'rea-ci-estimate', style: { left: pct(estimate) + '%' } }),
    ),
    h('div', { className: 'rea-interval-values' },
      h('span', null, numberText(low) + unit),
      h('strong', null, numberText(estimate) + unit),
      h('span', null, numberText(high) + unit),
    ),
    hasThreshold ? h('div', { className: 'rea-interval-legend' },
      h('span', { className: 'rea-legend-item' }, h('i', { className: 'rea-legend-ci' }), '置信区间'),
      h('span', { className: 'rea-legend-item' }, h('i', { className: 'rea-legend-threshold' }), '实际意义界线 ' + numberText(threshold) + unit),
    ) : h('p', { className: 'rea-muted' }, '保存分析计划后，可在此对照预设的实际意义阈值。'),
  );
}

function AdjudicationPanel({ services, label }) {
  const [runId, setRunId] = useState('');
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const queryGenerationRef = useRef(0);

  useEffect(() => () => { queryGenerationRef.current += 1; }, []);

  async function loadSnapshot(event) {
    event?.preventDefault?.();
    const queryGeneration = ++queryGenerationRef.current;
    setSnapshot(null);
    setError('');
    setLoading(false);
    const requestedId = runId.trim();
    if (!requestedId) {
      setError('请输入 profile_data 返回的 run_id。');
      return;
    }
    if (!RUN_ID_PATTERN.test(requestedId)) {
      setError('run_id 格式不正确，请粘贴 profile_data 成功返回的完整 UUID。');
      return;
    }
    if (!services?.call) {
      setError('当前会话的只读服务不可用。');
      return;
    }

    setLoading(true);
    try {
      const result = await services.call(SERVICE, { run_id: requestedId });
      if (queryGeneration !== queryGenerationRef.current) return;
      setSnapshot(result);
    } catch (loadError) {
      if (queryGeneration !== queryGenerationRef.current) return;
      const message = loadError && typeof loadError.message === 'string' ? loadError.message.slice(0, 300) : '';
      setError(message ? '读取失败：' + message : '读取失败。请确认插件和只读服务已启用，并检查 run_id。');
    } finally {
      if (queryGeneration === queryGenerationRef.current) setLoading(false);
    }
  }

  const profile = snapshot?.profile;
  const request = snapshot?.request;
  const analysis = snapshot?.analysis;
  const verdict = snapshot?.verdict;
  const category = verdict?.category;
  const stateLabel = ({
    not_found: '未找到该运行',
    incomplete: '运行记录不完整',
    profiled: '画像已保存，待确认计划',
    planned: '计划已保存，待统计',
    analyzed: '统计已完成，待裁决',
    complete: '裁决已保存',
  })[snapshot?.state] ?? '尚未载入运行';
  const paired = profile?.design === 'paired';
  const statusClass = category === 'meaningful_improvement_supported'
    ? 'rea-status-positive'
    : category === 'no_meaningful_improvement_detected'
      ? 'rea-status-neutral'
      : category === 'not_enough_evidence'
        ? 'rea-status-caution'
        : 'rea-status-pending';

  return h('section', { className: 'rea-panel', 'aria-label': label },
    h('header', { className: 'rea-hero' },
      h('div', { className: 'rea-brand-mark', 'aria-hidden': true },
        h('svg', { viewBox: '0 0 32 32', focusable: 'false' },
          h('path', { d: 'M5 22.5 12 15l5 4 10-11', fill: 'none', stroke: 'currentColor', strokeWidth: '2.4', strokeLinecap: 'round', strokeLinejoin: 'round' }),
          h('path', { d: 'M20 8h7v7', fill: 'none', stroke: 'currentColor', strokeWidth: '2.4', strokeLinecap: 'round', strokeLinejoin: 'round' }),
          h('path', { d: 'M5 27h22', fill: 'none', stroke: 'currentColor', strokeWidth: '1.6', strokeLinecap: 'round', opacity: '.55' }),
        ),
      ),
      h('div', { className: 'rea-hero-copy' },
        h('p', { className: 'rea-eyebrow' }, 'EVIDENCE WORKBENCH'),
        h('h2', null, label),
        h('p', { className: 'rea-hero-subtitle' }, '让数据、阈值与结论一目了然'),
      ),
      h('span', { className: 'rea-live-dot', title: '本地分析工作台' }),
    ),
    h('div', { className: 'rea-run-card' },
      h('div', { className: 'rea-section-heading' },
        h('span', { className: 'rea-step-index' }, '01'),
        h('div', null,
          h('h3', null, '载入一次分析'),
          h('p', null, '使用数据画像返回的运行 ID'),
        ),
      ),
      h('form', { className: 'rea-run-form', onSubmit: loadSnapshot },
        h('label', { className: 'visually-hidden', htmlFor: 'rea-run-id' }, '运行 ID'),
        h('input', {
          id: 'rea-run-id',
          value: runId,
          onChange: (event) => setRunId(event.currentTarget.value),
          placeholder: '粘贴完整的 run_id',
          autoComplete: 'off',
          spellCheck: false,
        }),
        h('button', { type: 'submit', disabled: loading }, loading ? '读取中…' : '查看结果'),
      ),
      error ? h('p', { className: 'rea-error', role: 'alert' }, error) : null,
    ),
    !snapshot ? h('section', { className: 'rea-empty-state' },
      h('div', { className: 'rea-empty-orbit', 'aria-hidden': true },
        h('span', null), h('span', null), h('span', null),
      ),
      h('h3', null, '研究证据，逐步成形'),
      h('p', null, '先拖入 CSV 并发送分析请求。Agent 完成画像、统计与裁决后，在这里载入完整结果。'),
      h('div', { className: 'rea-workflow-steps' },
        h('span', null, '数据画像'), h('i', null, '›'),
        h('span', null, '统计分析'), h('i', null, '›'),
        h('span', null, '证据裁决'),
      ),
    ) : null,
    snapshot ? h('p', { className: 'rea-muted rea-note-card' }, stateLabel + (snapshot.state === 'incomplete' ? '：可能是写入中断或数据画像产物缺失。' : '')) : null,
    profile ? h('section', { className: 'rea-result-section' },
      h('div', { className: 'rea-section-heading' },
        h('span', { className: 'rea-step-index' }, '02'),
        h('div', null,
          h('h3', null, '数据质量'),
          h('p', null, profile.ready_for_analysis ? '画像完成，可以进入分析' : '发现需要处理的数据问题'),
        ),
        h('span', { className: 'rea-quality-badge ' + (profile.ready_for_analysis ? 'is-ready' : 'is-blocked') }, profile.ready_for_analysis ? 'READY' : 'CHECK'),
      ),
      h('div', { className: 'rea-metric-grid' },
        h('div', { className: 'rea-metric-tile' }, h('span', null, '数据行数'), h('strong', null, valueText(profile.row_count))),
        h('div', { className: 'rea-metric-tile' }, h('span', null, paired ? '完整配对' : '有效样本（两组）'), h('strong', null, paired ? valueText(profile.complete_pair_count) : `${valueText(profile.available_before_count)} / ${valueText(profile.available_after_count)}`)),
        h('div', { className: 'rea-metric-tile' }, h('span', null, '缺失测量值'), h('strong', null, valueText((profile.before_missing_count ?? 0) + (profile.after_missing_count ?? 0)))),
      ),
      h('div', { className: 'rea-result-facts' },
        h(CountLine, { label: '研究设计', value: paired ? '配对样本' : '独立样本（Welch）' }),
        h(CountLine, { label: paired ? '测量时间点' : '比较组别', value: `${profile.before_column} → ${profile.after_column}` }),
        paired ? h(CountLine, { label: '配对依据', value: profile.pairing_key ? `ID 列：${profile.pairing_key}` : '用户确认行顺序' }) : null,
      ),
      profile.issues?.length ? h('ul', { className: 'rea-notes' }, profile.issues.map((item, index) => h('li', { key: 'issue-' + index }, item))) : null,
      profile.warnings?.length ? h('ul', { className: 'rea-notes rea-warnings' }, profile.warnings.map((item, index) => h('li', { key: 'warning-' + index }, item))) : null,
    ) : null,
    snapshot && profile && !analysis ? h('p', { className: 'rea-muted rea-note-card' }, '画像已保存，统计分析尚未运行。') : null,
    analysis ? h('section', { className: 'rea-result-section rea-analysis-section' },
      h('div', { className: 'rea-section-heading' },
        h('span', { className: 'rea-step-index' }, '03'),
        h('div', null,
          h('h3', null, request?.outcome_name || '统计分析'),
          h('p', null, analysis.design === 'paired' ? '配对 t 检验' : 'Welch 独立样本 t 检验'),
        ),
      ),
      h('div', { className: 'rea-estimate-card' },
        h('span', null, (analysis.design === 'paired' ? '配对平均变化' : '组间均值差') + ` · ${analysis.after_column} − ${analysis.before_column}`),
        h('strong', null, (analysis.mean_difference_after_minus_before > 0 ? '+' : '') + numberText(analysis.mean_difference_after_minus_before, 2)),
        h('small', null, request?.outcome_unit || '原始量纲'),
      ),
      h(EvidenceInterval, { analysis, request }),
      h('div', { className: 'rea-result-facts' },
        h(CountLine, { label: '样本量（前/后或组1/组2）', value: valueText(analysis.n_before) + ' / ' + valueText(analysis.n_after) }),
        paired ? h(CountLine, { label: '完整配对', value: valueText(analysis.n_complete_pairs) }) : null,
        h(CountLine, { label: '分析均值（前/后或组1/组2）', value: `${numberText(analysis.mean_before, 2)} / ${numberText(analysis.mean_after, 2)}` }),
        h(CountLine, { label: '统计量 / 自由度', value: `${numberText(analysis.statistic, 3)} / ${numberText(analysis.degrees_of_freedom, 2)}` }),
        h(CountLine, { label: '双侧 p 值', value: typeof analysis.p_value === 'number' && analysis.p_value < 0.001 ? '< 0.001' : numberText(analysis.p_value, 4) }),
        h(CountLine, { label: analysis.effect_size_name, value: numberText(analysis.effect_size, 3) }),
        h(CountLine, { label: '显著性水平 α', value: numberText(analysis.alpha, 3) }),
        h(CountLine, { label: '缺失测量（前/后或组1/组2）', value: `${analysis.missing_before} / ${analysis.missing_after}` }),
        h(CountLine, { label: paired ? '排除配对行' : '含未纳入测量的记录行', value: analysis.excluded_record_count }),
        request ? h(CountLine, { label: '缺失值排除已授权', value: request.allow_incomplete_cases ? '是' : '否' }) : null,
        request ? h(CountLine, { label: '阈值预先确定', value: request.threshold_predeclared ? '是' : '否' }) : null,
        request ? h(CountLine, { label: 'CSV 原始副本归档', value: request.archive_input_snapshot ? '已按用户同意归档' : '未归档' }) : null,
        request?.study_suitability ? h(CountLine, { label: '结局 / 实验单位', value: `${request.study_suitability.outcome_type} / ${request.study_suitability.experimental_unit}` }) : null,
        request?.study_suitability ? h(CountLine, { label: '独立性 / 聚类 / 额外重复测量', value: '均已确认满足当前 t 检验前提' }) : null,
      ),
      analysis.notes?.length ? h('ul', { className: 'rea-notes rea-warnings' }, analysis.notes.map((item, index) => h('li', { key: 'analysis-note-' + index }, item))) : null,
      analysis.excluded_record_count > 0 ? h('div', { className: 'rea-note-card' },
        h('strong', null, '排除记录审计'),
        h('p', null, `已记录 ${analysis.excluded_record_count} 条缺失测量记录；完整清单：${analysis.exclusion_log_artifact}（SHA-256 ${analysis.exclusion_log_sha256.slice(0, 12)}…）。`),
        analysis.exclusion_preview?.length ? h('ul', { className: 'rea-notes' }, analysis.exclusion_preview.map((row) => h('li', { key: 'excluded-' + row.data_row_number }, `数据行 ${row.data_row_number}：缺失 ${row.missing_columns.join('、')}；${row.reason === 'incomplete_pair' ? '整对排除' : '对应组测量排除'}`))) : null,
        analysis.excluded_record_count > analysis.exclusion_preview.length ? h('p', { className: 'rea-muted' }, `界面仅预览前 ${analysis.exclusion_preview.length} 条；文件包含完整清单。`) : null,
      ) : null,
      h('p', { className: 'rea-muted' }, `复现信息：插件 ${analysis.provenance.plugin_version}；统计脚本 SHA-256 ${analysis.provenance.runner_script_sha256.slice(0, 12)}…；输入文件 ${analysis.file_name}（SHA-256 ${analysis.file_sha256.slice(0, 12)}…）；来源 ${analysis.input_source === 'archived_snapshot' ? '已授权归档副本' : '工作区原 CSV'}。`),
    ) : null,
    verdict ? h('section', { className: 'rea-verdict-card ' + statusClass },
      h('div', { className: 'rea-verdict-topline' },
        h('span', { className: 'rea-step-index' }, '04'),
        h('span', { className: 'rea-verdict-kicker' }, 'EVIDENCE VERDICT'),
      ),
      h('h3', null, verdictLabel(verdict.category)),
      h('p', null, verdict.summary),
      verdict.reasons?.length ? h('div', null, h('strong', null, '裁决依据'), h('ul', { className: 'rea-notes' }, verdict.reasons.map((item, index) => h('li', { key: 'reason-' + index }, item)))) : null,
      verdict.limitations?.length ? h('div', null, h('strong', null, '局限'), h('ul', { className: 'rea-notes rea-warnings' }, verdict.limitations.map((item, index) => h('li', { key: 'limit-' + index }, item)))) : null,
      verdict.next_step ? h('p', null, h('strong', null, '下一步：'), verdict.next_step) : null,
    ) : snapshot && analysis ? h('section', { className: 'rea-verdict-card rea-status-pending' },
      h('div', { className: 'rea-verdict-topline' },
        h('span', { className: 'rea-step-index' }, '04'),
        h('span', { className: 'rea-verdict-kicker' }, 'EVIDENCE VERDICT'),
      ),
      h('h3', null, '统计已完成，等待证据裁决'),
      h('p', null, '请让 Agent 使用预先确认的阈值保存裁决，再重新载入此运行 ID。'),
    ) : null,
    snapshot ? h('p', { className: 'rea-run-footnote' }, 'RUN · ' + snapshot.run_id) : null,
  );
}

function fileToBase64(file) {
  return file.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const stride = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += stride) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + stride, bytes.length)));
    }
    return btoa(binary);
  });
}

let lastUploadPromptInstruction = null;

function appendFilePathToPrompt(relativePath, sessionId) {
  const prompt = document.getElementById('prompt');
  if (!prompt) return null;
  const line = '请分析我刚上传的 CSV 文件，并按科研证据裁决工作流先做数据画像、确认分析计划后再继续。文件路径：' + relativePath;
  const current = prompt.value;
  if (current.includes(relativePath)) return null;
  const separator = current === '' || current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
  prompt.value = current + separator + line;
  prompt.dispatchEvent(new Event('input', { bubbles: true }));
  prompt.focus();
  return { line, separator, sessionId, promptElement: prompt };
}

function removePromptInstruction(insertion) {
  if (!insertion?.line) return;
  const prompt = insertion.promptElement ?? document.getElementById('prompt');
  if (!prompt) return;
  const current = prompt.value;
  const start = current.lastIndexOf(insertion.line);
  if (start < 0) return;
  let removeFrom = start;
  if (insertion.separator && current.slice(start - insertion.separator.length, start) === insertion.separator) {
    removeFrom -= insertion.separator.length;
  }
  prompt.value = current.slice(0, removeFrom) + current.slice(start + insertion.line.length);
  prompt.dispatchEvent(new Event('input', { bubbles: true }));
}

function CsvUploadAttachment({ commands, sessionId }) {
  const [attachment, setAttachment] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);
  const uploaderRef = useRef(null);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const previousSessionIdRef = useRef(sessionId);
  const uploadInFlightRef = useRef(false);
  const lifecycleRef = useRef(true);

  useEffect(() => {
    lifecycleRef.current = true;
    return () => { lifecycleRef.current = false; };
  }, []);

  useEffect(() => {
    if (lastUploadPromptInstruction && lastUploadPromptInstruction.sessionId !== sessionId) {
      removePromptInstruction(lastUploadPromptInstruction);
      lastUploadPromptInstruction = null;
    }
    if (previousSessionIdRef.current === sessionId) return;
    previousSessionIdRef.current = sessionId;
    setAttachment(null);
    setUploading(false);
    setError('');
  }, [sessionId]);

  async function uploadFile(file) {
    setError('');
    if (!file) return;
    if (!sessionIdRef.current) {
      setError('请先打开一个会话，再上传 CSV。');
      return;
    }
    if (uploadInFlightRef.current) {
      setError('已有 CSV 正在上传，请等待完成后再试。');
      return;
    }
    if (attachment) {
      setError('当前消息已有文件，请先移除它再换另一个 CSV。');
      return;
    }
    if (!/\.csv$/iu.test(file.name)) {
      setError('这里只接收 CSV 文件。');
      return;
    }
    if (file.size === 0) {
      setError('这个文件是空的，请选择有内容的 CSV。');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError('拖放上传上限为 4 MB。更大的 CSV 可复制到工作区后按相对路径分析。');
      return;
    }
    if (!commands?.execute) {
      setError('上传服务暂不可用，请确认科研证据插件已启动。');
      return;
    }

    const sourceSessionId = sessionIdRef.current;
    uploadInFlightRef.current = true;
    setUploading(true);
    try {
      const contentBase64 = await fileToBase64(file);
      if (!lifecycleRef.current || sessionIdRef.current !== sourceSessionId) return;
      const result = await commands.execute('evidence-upload-csv', { file_name: file.name, content_base64: contentBase64 });
      if (!lifecycleRef.current || sessionIdRef.current !== sourceSessionId) return;
      const promptInstruction = appendFilePathToPrompt(result.relative_path, sourceSessionId);
      if (promptInstruction) lastUploadPromptInstruction = promptInstruction;
      setAttachment({ ...result, promptInstruction });
      setError('');
    } catch (uploadError) {
      if (!lifecycleRef.current || sessionIdRef.current !== sourceSessionId) return;
      const message = uploadError && typeof uploadError.message === 'string' ? uploadError.message.slice(0, 240) : '';
      setError(message ? '上传失败：' + message : '上传失败，请重试或将 CSV 放入当前工作区。');
    } finally {
      uploadInFlightRef.current = false;
      if (lifecycleRef.current && sessionIdRef.current === sourceSessionId) {
        setUploading(false);
        if (inputRef.current) inputRef.current.value = '';
      }
    }
  }

  uploaderRef.current = uploadFile;

  useEffect(() => {
    const composer = document.getElementById('composer');
    if (!composer) return undefined;
    const hasFiles = (event) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
    const onDragOver = (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      composer.classList.add('rea-csv-dragging');
      setDragging(true);
    };
    const onDragLeave = (event) => {
      if (composer.contains(event.relatedTarget)) return;
      composer.classList.remove('rea-csv-dragging');
      setDragging(false);
    };
    const onDrop = (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      composer.classList.remove('rea-csv-dragging');
      setDragging(false);
      const files = Array.from(event.dataTransfer.files ?? []);
      if (files.length > 1) {
        setError('请一次拖入一个 CSV 文件。');
        return;
      }
      uploaderRef.current?.(files[0]);
    };
    composer.addEventListener('dragover', onDragOver);
    composer.addEventListener('dragleave', onDragLeave);
    composer.addEventListener('drop', onDrop, true);
    return () => {
      composer.removeEventListener('dragover', onDragOver);
      composer.removeEventListener('dragleave', onDragLeave);
      composer.removeEventListener('drop', onDrop, true);
      composer.classList.remove('rea-csv-dragging');
    };
  }, []);

  return h('div', { className: 'rea-upload-slot' + (dragging ? ' is-dragging' : '') },
    h('input', {
      ref: inputRef,
      className: 'rea-file-input',
      type: 'file',
      accept: '.csv,text/csv',
      onChange: (event) => uploadFile(event.currentTarget.files?.[0]),
      tabIndex: -1,
      'aria-hidden': 'true',
    }),
    attachment ? h('div', { className: 'rea-attachment-chip', role: 'status' },
      h('span', { className: 'rea-file-glyph', 'aria-hidden': true }, 'CSV'),
      h('span', { className: 'rea-attachment-name', title: attachment.relative_path }, attachment.file_name),
      h('span', { className: 'rea-uploaded-label' }, '已就绪'),
      h('button', {
        type: 'button',
        className: 'rea-remove-attachment',
        onClick: () => {
          removePromptInstruction(attachment.promptInstruction);
          if (lastUploadPromptInstruction === attachment.promptInstruction) lastUploadPromptInstruction = null;
          setAttachment(null);
          setError('');
        },
        'aria-label': '从当前消息移除文件引用',
        title: '移除文件引用',
      }, '×'),
    ) : h('div', { className: 'rea-drop-prompt' },
      h('span', { className: 'rea-upload-icon', 'aria-hidden': true }, '＋'),
      h('span', null, dragging ? '松开鼠标，上传 CSV' : uploading ? '正在安全放入当前工作区…' : '拖入 CSV 到对话框，或'),
      !uploading ? h('button', {
        type: 'button',
        className: 'rea-browse-button',
        onClick: () => inputRef.current?.click(),
      }, '选择文件') : null,
      h('span', { className: 'rea-upload-limit' }, 'UTF-8 · 最大 4 MB'),
    ),
    error ? h('p', { className: 'rea-upload-error', role: 'alert' }, error) : null,
  );
}

export function apply(ctx, config) {
  const label = config?.publicConfig?.label ?? '科研证据裁决';
  const services = ctx.agnes?.services;
  const commands = ctx.commands;
  ctx.commands?.registerEffect?.({ id: 'evidence-upload-csv', title: '将拖入的 CSV 放入当前会话工作区', service: UPLOAD_SERVICE });
  ctx.slots.register(
    { name: 'workbench.panel', id: 'evidence-adjudication', priority: 0 },
    () => h(AdjudicationPanel, { services, label }),
  );
  ctx.slots.register(
    { name: 'conversation.input.attachments', id: 'evidence-csv-upload', priority: 0 },
    ({ sessionId }) => h(CsvUploadAttachment, { commands, sessionId }),
  );
}
