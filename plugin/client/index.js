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
      h('span', null, '均值变化的置信区间'),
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

  async function loadSnapshot(event) {
    event?.preventDefault?.();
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
    setError('');
    try {
      const result = await services.call(SERVICE, { run_id: requestedId });
      setSnapshot(result);
    } catch (loadError) {
      const message = loadError && typeof loadError.message === 'string' ? loadError.message.slice(0, 300) : '';
      setError(message ? '读取失败：' + message : '读取失败。请确认插件和只读服务已启用，并检查 run_id。');
    } finally {
      setLoading(false);
    }
  }

  const profile = snapshot?.profile;
  const request = snapshot?.request;
  const analysis = snapshot?.analysis;
  const verdict = snapshot?.verdict;
  const category = verdict?.category;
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
    snapshot && !profile ? h('p', { className: 'rea-muted rea-note-card' }, '此运行尚无数据画像。请确认 run_id 对应的是一次成功的 profile_data 结果。') : null,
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
        h('div', { className: 'rea-metric-tile' }, h('span', null, '完整配对'), h('strong', null, valueText(profile.complete_pair_count))),
        h('div', { className: 'rea-metric-tile' }, h('span', null, '缺失值'), h('strong', null, valueText((profile.before_missing_count ?? 0) + (profile.after_missing_count ?? 0)))),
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
          h('p', null, analysis.method_id === 'paired_t_test_mean_difference_v1' ? '配对 t 检验' : 'Welch 独立样本 t 检验'),
        ),
      ),
      h('div', { className: 'rea-estimate-card' },
        h('span', null, '平均变化 · 后测 − 前测'),
        h('strong', null, (analysis.mean_difference_after_minus_before > 0 ? '+' : '') + numberText(analysis.mean_difference_after_minus_before, 2)),
        h('small', null, request?.outcome_unit || '原始量纲'),
      ),
      h(EvidenceInterval, { analysis, request }),
      h('div', { className: 'rea-result-facts' },
        h(CountLine, { label: '样本量', value: valueText(analysis.n_before) + ' / ' + valueText(analysis.n_after) }),
        h(CountLine, { label: '双侧 p 值', value: typeof analysis.p_value === 'number' && analysis.p_value < 0.001 ? '< 0.001' : numberText(analysis.p_value, 4) }),
        h(CountLine, { label: analysis.effect_size_name, value: numberText(analysis.effect_size, 3) }),
        request ? h(CountLine, { label: '阈值预先确定', value: request.threshold_predeclared ? '是' : '否' }) : null,
      ),
    ) : null,
    verdict ? h('section', { className: 'rea-verdict-card ' + statusClass },
      h('div', { className: 'rea-verdict-topline' },
        h('span', { className: 'rea-step-index' }, '04'),
        h('span', { className: 'rea-verdict-kicker' }, 'EVIDENCE VERDICT'),
      ),
      h('h3', null, verdictLabel(verdict.category)),
      h('p', null, verdict.summary),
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
