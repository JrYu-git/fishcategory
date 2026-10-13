import { createElement as h, useEffect, useRef, useState } from 'react';

const UPLOAD_SERVICE = 'evidence.uploadcsv';
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
let stagedCsvFile = null;
let uploadedCsvAttachment = null;
let uploadedCsvSessionId = null;

function safeDiagnostic(error) {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_-]{1,40}$/u.test(error.code) ? error.code : '';
  if (code) return code;
  if (error?.name === 'TypeError') return '连接请求未完成';
  if (typeof error?.name === 'string' && /^[A-Za-z]{1,32}$/u.test(error.name)) return error.name;
  return '服务调用未完成';
}

function dashboardConnectionError(error) {
  const raw = typeof error?.message === 'string' ? error.message : '';
  if (/client service requires (?:an )?active session/i.test(raw)) {
    return '当前还没有活动对话。请先新建或打开一个对话，再点击“重新连接工作台”。';
  }
  if (/service.+(?:not found|unavailable)|unknown service/i.test(raw)) {
    return '工作台连接服务暂不可用。请关闭后重新运行 start.bat；如果仍失败，请联系维护者。';
  }
  return '无法读取本机工作台地址。请确认便携包仍在运行，然后点击“重新连接工作台”；仍失败时请把下方排查信息发给维护者。';
}

function uploadFailureMessage(error) {
  const raw = typeof error?.message === 'string' ? error.message : '';
  const text = raw.toLowerCase();
  if (/only \.csv|csv files? (?:are|is) supported/.test(text)) return '这里只接收 CSV 文件，请重新选择以 .csv 结尾的文件。';
  if (/uploaded csv is empty|file is empty|empty or is not a text csv/.test(text)) return '文件为空或不是可读取的文本 CSV。请检查文件后重新选择。';
  if (/limited to 4 mb|4 mb/.test(text)) return '拖放上传上限为 4 MB。较大的 CSV 请复制到工作区，再在提示词中填写相对路径。';
  if (/exceeds the supported 25 mb/.test(text)) return '转换后的文件超过 25 MB 上限。请缩小文件后再上传。';
  if (/could not be decoded|selected source encoding|encoding is invalid/.test(text)) return '文件编码与当前选择不匹配。请更换“源文件编码”后重新上传。';
  if (/active agnes workspace could not be determined|workspace.*could not be determined/.test(text)) return '当前对话没有连接到便携包工作区。请从便携包启动 AGH，打开对话后再上传。';
  if (/client service requires (?:an )?active session/i.test(raw)) return '当前还没有活动对话。请先新建或打开一个对话，再重新上传 CSV。';
  if (/enospc/.test(text)) return '电脑磁盘空间不足，文件没有保存。请清理空间后重试。';
  if (/eacces|eperm/.test(text)) return '没有权限将文件保存到工作区。请确认工作区文件夹可写，再重试。';
  return `文件读取或保存没有完成。请重新选择 CSV 并重试；仍失败时请把排查信息“${safeDiagnostic(error)}”发给维护者。`;
}

function AdjudicationPanel({ services, label, sessionId }) {
  const noSessionMessage = '当前没有活动对话。工作台由启动程序在独立网页中打开；如果已关闭，请重新运行 start.bat。';
  const [dashboard, setDashboard] = useState(() => sessionId
    ? { loading: true, url: '', message: '' }
    : { loading: false, url: '', message: noSessionMessage });

  async function refreshDashboard() {
    if (!sessionId) {
      setDashboard({ loading: false, url: '', message: noSessionMessage });
      return;
    }
    setDashboard({ loading: true, url: '', message: '正在连接本机工作台…' });
    if (!services?.call) {
      setDashboard({ loading: false, url: '', message: '当前会话无法读取本地工作台地址。请重新启动便携包。' });
      return;
    }
    try {
      const result = await services.call('evidence.dashboard', {});
      const url = typeof result?.url === 'string' && /^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/u.test(result.url) ? result.url : '';
      setDashboard({
        loading: false,
        url: result?.available && url ? url : '',
        message: result?.available && url ? '裁决记录会在独立网页中自动刷新。' : (result?.message || '本地工作台尚未启动。请关闭后重新运行 start.bat。'),
      });
    } catch (error) {
      setDashboard({ loading: false, url: '', message: dashboardConnectionError(error), diagnostic: safeDiagnostic(error) });
    }
  }

  useEffect(() => { refreshDashboard(); }, [sessionId]);

  return h('section', { className: 'rea-launcher', 'aria-label': label },
    h('div', { className: 'rea-launcher-brand' },
      h('span', { className: 'rea-launcher-mark', 'aria-hidden': 'true' },
        h('i', null), h('i', null), h('i', null)),
      h('div', null,
        h('span', { className: 'rea-launcher-eyebrow' }, 'RESEARCH WORKBENCH'),
        h('h2', null, '科研证据裁决'),
      ),
    ),
    h('p', { className: 'rea-launcher-copy' }, '数据画像、统计结果和证据裁决已移至独立工作台网页。'),
    dashboard.url
      ? h('a', { className: 'rea-launcher-link', href: dashboard.url, target: '_blank', rel: 'noopener noreferrer' },
        '打开独立工作台', h('span', { 'aria-hidden': 'true' }, '↗'))
      : sessionId
        ? h('button', { className: 'rea-launcher-link', type: 'button', disabled: dashboard.loading, onClick: refreshDashboard },
          dashboard.loading ? '正在连接…' : '重新连接工作台')
        : null,
    h('p', { className: 'rea-launcher-status', role: 'status' }, dashboard.message),
    dashboard.diagnostic
      ? h('details', { className: 'rea-launcher-diagnostic' },
        h('summary', null, '排查信息（可复制给维护者）'),
        h('code', null, dashboard.diagnostic))
      : null,
  );
}
function fileToBase64(file, onProgress, readerRef) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    readerRef.current = reader;
    const clearReader = () => {
      if (readerRef.current === reader) readerRef.current = null;
    };
    reader.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.min(95, Math.round((event.loaded / event.total) * 95)));
    };
    reader.onerror = () => {
      clearReader();
      reject(reader.error ?? new Error('The browser could not read this file.'));
    };
    reader.onabort = () => {
      clearReader();
      const error = new Error('File reading was cancelled.');
      error.name = 'AbortError';
      reject(error);
    };
    reader.onload = () => {
      try {
        if (!(reader.result instanceof ArrayBuffer)) throw new Error('The browser returned an invalid file buffer.');
        const bytes = new Uint8Array(reader.result);
        let binary = '';
        const stride = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += stride) {
          binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + stride, bytes.length)));
        }
        clearReader();
        resolve(btoa(binary));
      } catch (error) {
        clearReader();
        reject(error);
      }
    };
    reader.readAsArrayBuffer(file);
  });
}

let lastUploadPromptInstruction = null;

function appendFilePathToPrompt(relativePath, sessionId, mapping = null) {
  const prompt = document.getElementById('prompt');
  if (!prompt) return null;
  const selectedColumns = mapping?.before && mapping?.after
    ? ` 我选择的比较列为「${mapping.before}」和「${mapping.after}」；研究设计、配对依据及阈值请先向我确认。`
    : '';
  const line = '请分析我刚上传的 CSV 文件，并按科研证据裁决工作流先做数据画像、确认分析计划后再继续。文件路径：' + relativePath + selectedColumns;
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
  const [attachment, setAttachmentState] = useState(() => (
    sessionId && uploadedCsvSessionId === sessionId ? uploadedCsvAttachment : null
  ));
  const [pendingFile, setPendingFileState] = useState(() => stagedCsvFile);
  const [sourceEncoding, setSourceEncoding] = useState('utf-8');
  const [selectedBefore, setSelectedBefore] = useState('');
  const [selectedAfter, setSelectedAfter] = useState('');
  const [promptReferenceMissing, setPromptReferenceMissing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);
  const uploaderRef = useRef(null);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  function setAttachment(value) {
    uploadedCsvAttachment = value;
    uploadedCsvSessionId = value && sessionIdRef.current ? sessionIdRef.current : null;
    setAttachmentState(value);
  }
  const previousSessionIdRef = useRef(sessionId);
  const uploadInFlightRef = useRef(false);
  const activeReaderRef = useRef(null);
  const lifecycleRef = useRef(true);

  function setPendingFile(file) {
    stagedCsvFile = file;
    setPendingFileState(file);
  }

  useEffect(() => {
    lifecycleRef.current = true;
    return () => {
      lifecycleRef.current = false;
      if (activeReaderRef.current?.readyState === FileReader.LOADING) activeReaderRef.current.abort();
    };
  }, []);

  useEffect(() => {
    if (lastUploadPromptInstruction && lastUploadPromptInstruction.sessionId !== sessionId) {
      removePromptInstruction(lastUploadPromptInstruction);
      lastUploadPromptInstruction = null;
    }
    if (previousSessionIdRef.current === sessionId) return;
    previousSessionIdRef.current = sessionId;
    const readingFile = activeReaderRef.current?.readyState === FileReader.LOADING;
    if (readingFile) activeReaderRef.current.abort();
    setAttachment(null);
    if (!uploadInFlightRef.current || readingFile) {
      setUploading(false);
      setUploadProgress(null);
    }
    setError(pendingFile
      ? (sessionId
        ? 'CSV 已暂存。为避免发到错误的对话，请确认当前会话后点击“上传到当前会话”。'
        : 'CSV 已暂存。先发送一条消息建立会话；建立后请确认目标会话，再点击上传。')
      : (uploadInFlightRef.current && !readingFile
        ? '上传已提交给本机保存流程。切换会话后不会自动把文件路径附加到新对话。'
        : ''));
  }, [sessionId]);

  useEffect(() => {
    const prompt = document.getElementById('prompt');
    if (!prompt || !attachment) {
      setPromptReferenceMissing(false);
      return undefined;
    }
    const onInput = () => {
      const hasReference = prompt.value.includes(attachment.relative_path);
      setPromptReferenceMissing(!hasReference);
      if (!hasReference && lastUploadPromptInstruction === attachment.promptInstruction) lastUploadPromptInstruction = null;
    };
    onInput();
    prompt.addEventListener('input', onInput);
    return () => prompt.removeEventListener('input', onInput);
  }, [attachment]);

  function updateMapping(before, after) {
    setSelectedBefore(before);
    setSelectedAfter(after);
    if (!attachment || !before || !after || before === after) return;
    removePromptInstruction(attachment.promptInstruction);
    const promptInstruction = appendFilePathToPrompt(attachment.relative_path, sessionIdRef.current, { before, after });
    if (promptInstruction) lastUploadPromptInstruction = promptInstruction;
    setAttachment({ ...attachment, promptInstruction });
    setPromptReferenceMissing(false);
  }

  function restorePromptReference() {
    if (!attachment) return;
    const promptInstruction = appendFilePathToPrompt(attachment.relative_path, sessionIdRef.current, {
      before: selectedBefore,
      after: selectedAfter,
    });
    if (promptInstruction) {
      lastUploadPromptInstruction = promptInstruction;
      setAttachment({ ...attachment, promptInstruction });
      setPromptReferenceMissing(false);
    }
  }

  async function uploadFile(file) {
    setError('');
    if (!file) return;
    if (uploadInFlightRef.current) {
      setError('已有 CSV 正在上传，请等待完成后再试。');
      return;
    }
    if (attachment) {
      setError('当前消息已有文件，请先移除它再换另一个 CSV。');
      return;
    }
    if (pendingFile) {
      setError('已有 CSV 暂存。请先确认上传到当前会话，或取消暂存后再换文件。');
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
    if (!sessionIdRef.current) {
      setPendingFile(file);
      setError('CSV 已暂存。请先建立或切换到目标会话，再确认后点击“上传到当前会话”。');
      return;
    }
    if (!commands?.execute) {
      setError('上传服务暂不可用，请确认科研证据插件已启动。');
      return;
    }

    const sourceSessionId = sessionIdRef.current;
    uploadInFlightRef.current = true;
    setUploading(true);
    setUploadProgress({ phase: 'reading', percent: 0 });
    try {
      const contentBase64 = await fileToBase64(file, (percent) => {
        if (lifecycleRef.current && sessionIdRef.current === sourceSessionId) {
          setUploadProgress({ phase: 'reading', percent });
        }
      }, activeReaderRef);
      if (!lifecycleRef.current || sessionIdRef.current !== sourceSessionId) return;
      setUploadProgress({ phase: 'saving', percent: 100 });
      const result = await commands.execute('evidence-upload-csv', { file_name: file.name, content_base64: contentBase64, source_encoding: sourceEncoding });
      if (!lifecycleRef.current) return;
      if (sessionIdRef.current !== sourceSessionId) {
        setError(`CSV 已保存到工作区（${result.relative_path}），但会话已切换。为避免误发，路径没有附加到当前对话；请切回原会话或手动引用该路径。`);
        return;
      }
      const promptInstruction = appendFilePathToPrompt(result.relative_path, sourceSessionId);
      if (promptInstruction) lastUploadPromptInstruction = promptInstruction;
      setAttachment({ ...result, promptInstruction });
      setSelectedBefore('');
      setSelectedAfter('');
      setPromptReferenceMissing(false);
      setError('');
    } catch (uploadError) {
      if (!lifecycleRef.current) return;
      if (uploadError?.name === 'AbortError') {
        setError(sessionIdRef.current === sourceSessionId
          ? '已取消读取；文件尚未上传到工作区。'
          : '会话已切换，读取已停止；文件尚未上传到工作区。');
        return;
      }
      setError(sessionIdRef.current === sourceSessionId
        ? uploadFailureMessage(uploadError)
        : '会话已切换，CSV 上传没有完成。请确认当前对话后重新选择文件。');
    } finally {
      uploadInFlightRef.current = false;
      if (lifecycleRef.current) {
        setUploading(false);
        setUploadProgress(null);
        if (inputRef.current) inputRef.current.value = '';
      }
    }
  }

  function cancelFileRead() {
    const reader = activeReaderRef.current;
    if (reader?.readyState === FileReader.LOADING) {
      setError('正在取消读取…');
      reader.abort();
    }
  }

  function uploadStagedFile() {
    if (!pendingFile || !sessionIdRef.current) return;
    if (!commands?.execute) {
      setError('上传服务暂不可用；暂存的 CSV 仍保留，请确认科研证据插件已启动后重试。');
      return;
    }
    const file = pendingFile;
    setPendingFile(null);
    setError('');
    uploaderRef.current?.(file);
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
    pendingFile && !attachment ? h('div', { className: 'rea-attachment-chip', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
      h('span', { className: 'rea-file-glyph', 'aria-hidden': true }, 'CSV'),
      h('span', { className: 'rea-attachment-name' }, pendingFile.name),
      h('span', { className: 'rea-uploaded-label' }, sessionId ? '待确认会话' : '待建立会话'),
      sessionId ? h('button', { type: 'button', className: 'rea-upload-confirm', onClick: uploadStagedFile }, '上传到当前会话') : null,
      h('button', { type: 'button', className: 'rea-remove-attachment', onClick: () => { setPendingFile(null); setError(''); }, 'aria-label': '取消暂存文件' }, '×'),
    ) : attachment ? h('div', { className: 'rea-attachment-chip', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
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
          setSelectedBefore('');
          setSelectedAfter('');
          setPromptReferenceMissing(false);
          setError('');
        },
        'aria-label': '从当前消息移除文件引用',
        title: '移除文件引用',
      }, '×'),
    ) : h('div', { className: 'rea-drop-prompt' },
      h('span', { className: 'rea-upload-icon', 'aria-hidden': true }, '＋'),
      h('span', { role: dragging ? 'status' : undefined, 'aria-live': dragging ? 'polite' : 'off', 'aria-atomic': 'true' }, dragging ? '松开鼠标，上传 CSV' : uploading ? (uploadProgress?.phase === 'reading' ? '正在读取 CSV…' : '正在等待本机保存确认…') : '拖入 CSV 到对话框，或'),
      !uploading ? h('button', {
        type: 'button',
        className: 'rea-browse-button',
        onClick: () => inputRef.current?.click(),
      }, '选择文件') : null,
      h('span', { className: 'rea-upload-limit' }, '最大 4 MB'),
    ),
    uploading ? h('div', { className: 'rea-upload-progress', role: 'status', 'aria-live': 'polite' },
      uploadProgress?.phase === 'reading'
        ? h('span', null, `读取进度 ${uploadProgress.percent ?? 0}%`)
        : h('span', null, '文件已读取。请在 AGH 确认框中允许或拒绝保存。'),
      uploadProgress?.phase === 'reading' ? h('progress', { max: 100, value: uploadProgress.percent ?? 0, 'aria-label': 'CSV 文件读取进度' }) : null,
      uploadProgress?.phase === 'reading' ? h('button', { type: 'button', className: 'rea-upload-cancel', onClick: cancelFileRead }, '取消读取') : null,
    ) : null,
    !attachment ? h('label', { className: 'rea-encoding-choice' }, '源文件编码 ',
      h('select', { value: sourceEncoding, onChange: (event) => setSourceEncoding(event.currentTarget.value) },
        h('option', { value: 'utf-8' }, 'UTF-8'),
        h('option', { value: 'gb18030' }, 'GBK / GB18030'),
        h('option', { value: 'utf-16le' }, 'UTF-16 LE'),
      ),
    ) : null,
    attachment?.preview ? h('div', { className: 'rea-upload-preview' },
      h('strong', null, 'CSV 预览 · ' + attachment.preview.header_count + ' 列'),
      h('p', null, '源编码 ' + attachment.source_encoding + ' → 保存为 UTF-8；原文件 SHA-256 ' + attachment.source_sha256.slice(0, 12) + '…'),
      attachment.preview.error ? h('p', { className: 'rea-upload-error' }, '预览解析失败：' + attachment.preview.error) : null,
      attachment.preview.headers.length ? h('div', { className: 'rea-preview-scroll', role: 'region', 'aria-label': 'CSV 数据预览' },
        h('table', { 'aria-label': 'CSV 数据预览表' },
          h('thead', null, h('tr', null, attachment.preview.headers.map((head, index) => h('th', { key: index, scope: 'col' }, head)))),
          h('tbody', null, attachment.preview.rows.map((row, rowIndex) => h('tr', { key: rowIndex },
            row.map((cell, cellIndex) => h('td', { key: cellIndex }, cell))))),
        ),
      ) : null,
      attachment.preview.headers.length > 1 ? h('div', { className: 'rea-mapping-controls' },
        h('label', null, '第一比较列 ', h('select', { value: selectedBefore, onChange: (event) => updateMapping(event.currentTarget.value, selectedAfter) },
          h('option', { value: '' }, '请选择'),
          attachment.preview.headers.map((head) => h('option', { key: 'b-' + head, value: head }, head)),
        )),
        h('label', null, '第二比较列 ', h('select', { value: selectedAfter, onChange: (event) => updateMapping(selectedBefore, event.currentTarget.value) },
          h('option', { value: '' }, '请选择'),
          attachment.preview.headers.map((head) => h('option', { key: 'a-' + head, value: head }, head)),
        )),
      ) : null,
      selectedBefore && selectedAfter && selectedBefore === selectedAfter ? h('p', { className: 'rea-upload-error', role: 'alert' }, '两列不能相同。') : null,
    ) : null,
    attachment && promptReferenceMissing ? h('p', { className: 'rea-prompt-reference-warning', role: 'status' },
      'CSV 仍已上传；当前提示词里没有文件路径。',
      h('button', { type: 'button', onClick: restorePromptReference }, '将 CSV 路径加回提示词'),
    ) : null,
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
    ({ sessionId }) => h(AdjudicationPanel, { services, label, sessionId }),
  );
  ctx.slots.register(
    { name: 'conversation.input.attachments', id: 'evidence-csv-upload', priority: 0 },
    ({ sessionId }) => h(CsvUploadAttachment, { commands, sessionId }),
  );
}
