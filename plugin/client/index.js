import { createElement as h, useState } from 'react';

const SERVICE = 'evidence.adjudication';
const RUN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function valueText(value) {
  return value === null || value === undefined ? '未提供' : String(value);
}

function CountLine({ label, value }) {
  return h('div', { className: 'rea-count-line' },
    h('span', null, label),
    h('strong', null, valueText(value)),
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
    } catch (error) {
      const message = error && typeof error.message === 'string' ? error.message.slice(0, 300) : '';
      setError(message ? `读取失败：${message}` : '读取失败。请确认插件和只读服务已启用，并检查 run_id。');
    } finally {
      setLoading(false);
    }
  }

  const profile = snapshot?.profile;
  const analysis = snapshot?.analysis;
  const verdict = snapshot?.verdict;

  return h('section', { className: 'rea-panel', 'aria-label': label },
    h('h2', null, label),
    h('form', { className: 'rea-run-form', onSubmit: loadSnapshot },
      h('label', { htmlFor: 'rea-run-id' }, '运行 ID'),
      h('input', {
        id: 'rea-run-id',
        value: runId,
        onChange: (event) => setRunId(event.currentTarget.value),
        placeholder: '粘贴 run_id',
        autoComplete: 'off',
        spellCheck: false,
      }),
      h('button', { type: 'submit', disabled: loading }, loading ? '读取中…' : '查看'),
    ),
    error ? h('p', { className: 'rea-error', role: 'alert' }, error) : null,
    !snapshot && !error ? h('p', { className: 'rea-muted' }, '输入一次运行 ID，查看数据画像、统计结果和裁决状态。') : null,
    snapshot && !profile ? h('p', { className: 'rea-muted' }, '尚未创建数据画像。') : null,
    profile ? h('section', { className: 'rea-card' },
      h('h3', null, '数据画像'),
      h('p', { className: profile.ready_for_analysis ? 'rea-status rea-status-ready' : 'rea-status rea-status-blocked' }, profile.ready_for_analysis ? '数据质量通过' : '存在数据质量问题'),
      h(CountLine, { label: '数据行数', value: profile.row_count }),
      h(CountLine, { label: '缺失值（改动前 / 后）', value: `${profile.before_missing_count} / ${profile.after_missing_count}` }),
      h(CountLine, { label: '非数值（改动前 / 后）', value: `${profile.before_non_numeric_count} / ${profile.after_non_numeric_count}` }),
      h(CountLine, { label: '完整配对数', value: profile.complete_pair_count }),
      profile.issues?.length ? h('ul', { className: 'rea-notes' }, profile.issues.map((item, index) => h('li', { key: `issue-${index}` }, item))) : null,
      profile.warnings?.length ? h('ul', { className: 'rea-notes rea-warnings' }, profile.warnings.map((item, index) => h('li', { key: `warning-${index}` }, item))) : null,
    ) : null,
    snapshot && profile && !analysis ? h('p', { className: 'rea-muted' }, '尚未运行统计分析。') : null,
    analysis ? h('section', { className: 'rea-card' },
      h('h3', null, '统计结果'),
      h(CountLine, { label: '方法', value: analysis.method_id }),
      h(CountLine, { label: '均值差（改动后 − 改动前）', value: analysis.mean_difference_after_minus_before }),
      h(CountLine, { label: '置信区间', value: `[${valueText(analysis.mean_difference_ci?.[0])}, ${valueText(analysis.mean_difference_ci?.[1])}] (${analysis.confidence_level * 100}%)` }),
      h(CountLine, { label: 'p 值', value: analysis.p_value }),
      h(CountLine, { label: analysis.effect_size_name, value: analysis.effect_size }),
      h(CountLine, { label: '样本数（改动前 / 后）', value: `${analysis.n_before} / ${analysis.n_after}` }),
    ) : null,
    analysis && !verdict ? h('p', { className: 'rea-muted' }, '尚未保存裁决。') : null,
    verdict ? h('section', { className: 'rea-card' },
      h('h3', null, '证据裁决'),
      h('p', { className: 'rea-verdict-category' }, verdict.category),
      h('p', null, verdict.summary),
    ) : null,
  );
}

export function apply(ctx, config) {
  const label = config?.publicConfig?.label ?? '科研证据裁决';
  const services = ctx.agnes?.services;
  ctx.slots.register(
    { name: 'workbench.panel', id: 'evidence-adjudication', priority: 0 },
    () => h(AdjudicationPanel, { services, label }),
  );
}
