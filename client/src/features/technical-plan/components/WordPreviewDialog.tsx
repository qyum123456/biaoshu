import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createWordPreview,
  getWordPreview,
  saveWordPreview,
  WordPreviewConflictError,
  type WordPreviewBlock,
  type WordPreviewDocument,
  type WordPreviewEdit,
  type WordPreviewMeta,
} from '../../../shared/api/export';

interface WordPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onExport: () => Promise<void> | void;
  exporting?: boolean;
}

interface PreviewState {
  meta: WordPreviewMeta;
  document: WordPreviewDocument;
  drafts: Record<string, string>;
}

function isHeadingStyle(styleId?: string, text?: string): boolean {
  if (styleId && /heading|title|toc/i.test(styleId)) return true;
  const value = String(text || '').trim();
  return value.length > 0 && value.length <= 40 && !value.includes('\n') && /^第?[一二三四五六七八九十百千0-9]+/.test(value);
}

function AutoTextarea({
  value,
  readOnly,
  onChange,
  ariaLabel,
  heading,
}: {
  value: string;
  readOnly?: boolean;
  onChange?: (value: string) => void;
  ariaLabel: string;
  heading?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${Math.max(heading ? 28 : 24, node.scrollHeight)}px`;
  }, [value, heading]);
  return (
    <textarea
      ref={ref}
      className={`word-preview-text${heading ? ' is-heading' : ''}${readOnly ? ' is-readonly' : ''}`}
      value={value}
      readOnly={readOnly}
      aria-label={ariaLabel}
      rows={1}
      onChange={(event) => onChange?.(event.target.value)}
    />
  );
}

function groupBlocks(blocks: WordPreviewBlock[]): Array<
  | { type: 'paragraph'; block: WordPreviewBlock }
  | { type: 'table'; tableId: string; rows: WordPreviewBlock[][] }
> {
  const result: Array<{ type: 'paragraph'; block: WordPreviewBlock } | { type: 'table'; tableId: string; rows: WordPreviewBlock[][] }> = [];
  const seenTables = new Set<string>();
  for (const block of blocks) {
    if (block.kind !== 'table-cell' || !block.tableId) {
      result.push({ type: 'paragraph', block });
      continue;
    }
    if (seenTables.has(block.tableId)) continue;
    seenTables.add(block.tableId);
    const cells = blocks.filter((item) => item.tableId === block.tableId);
    const rowMap = new Map<number, WordPreviewBlock[]>();
    for (const cell of cells) {
      const row = rowMap.get(cell.rowIndex || 0) || [];
      row.push(cell);
      rowMap.set(cell.rowIndex || 0, row);
    }
    const rows = [...rowMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, row]) => row.sort((a, b) => (a.cellIndex || 0) - (b.cellIndex || 0)));
    result.push({ type: 'table', tableId: block.tableId, rows });
  }
  return result;
}

function summarizeMeta(meta: WordPreviewMeta): string {
  const parts = [
    `已写入 ${meta.filledCount} 个正文小节`,
    `${meta.filledFixedCount} 个固定栏位`,
    `${meta.filledTableCellCount} 个表格单元格`,
  ];
  if (meta.unresolvedFixedLabels.length) {
    parts.push(`另有 ${meta.unresolvedFixedLabels.length} 个栏位仍需手工补全`);
  }
  return `${parts.join('，')}。`;
}

export default function WordPreviewDialog({ open, onOpenChange, onExport, exporting }: WordPreviewDialogProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [state, setState] = useState<PreviewState | null>(null);
  const [confirm, setConfirm] = useState<{
    title: string;
    description: string;
    confirmText: string;
    cancelText: string;
    resolve: (value: boolean) => void;
  } | null>(null);

  const confirmAsync = (options: { title: string; description: string; confirmText: string; cancelText: string }) =>
    new Promise<boolean>((resolve) => {
      setConfirm({ ...options, resolve });
    });

  const closeConfirm = (value: boolean) => {
    const current = confirm;
    setConfirm(null);
    current?.resolve(value);
  };

  const dirty = useMemo(() => {
    if (!state) return false;
    return state.document.blocks.some((block) => (state.drafts[block.id] ?? block.text) !== block.text);
  }, [state]);

  const loadOrCreate = useCallback(async (force = false) => {
    setLoading(true);
    setError('');
    try {
      const existing = force ? null : await getWordPreview();
      const payload = existing || await createWordPreview({ force });
      const drafts: Record<string, string> = {};
      for (const block of payload.document.blocks) drafts[block.id] = block.text;
      setState({ meta: payload.meta, document: payload.document, drafts });
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '无法生成 Word 预览');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setError('');
      return;
    }
    void loadOrCreate(false);
  }, [open, loadOrCreate]);

  const applyPayload = (payload: { meta: WordPreviewMeta; document: WordPreviewDocument }) => {
    const drafts: Record<string, string> = {};
    for (const block of payload.document.blocks) drafts[block.id] = block.text;
    setState({ meta: payload.meta, document: payload.document, drafts });
  };

  const handleSave = async (): Promise<boolean> => {
    if (!state) return false;
    const edits: WordPreviewEdit[] = state.document.blocks
      .filter((block) => block.editable && (state.drafts[block.id] ?? block.text) !== block.text)
      .map((block) => ({
        id: block.id,
        kind: block.kind,
        sourceFileHash: block.sourceFileHash,
        expectedText: block.expectedText,
        bodyBlockIndex: block.bodyBlockIndex,
        value: state.drafts[block.id] ?? block.text,
      }));
    setSaving(true);
    setError('');
    try {
      const payload = await saveWordPreview(edits);
      applyPayload(payload);
      return true;
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '保存预览失败');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleRegenerate = async () => {
    if (state?.meta.hasEdits || dirty) {
      const confirmed = await confirmAsync({
        title: '重新生成预览？',
        description: '重新生成会按最新正文重新编译官方格式 Word，并覆盖当前已保存或未保存的预览修改。',
        confirmText: '重新生成',
        cancelText: '取消',
      });
      if (!confirmed) return;
    }
    try {
      setLoading(true);
      setError('');
      const payload = await createWordPreview({ force: true });
      applyPayload(payload);
    } catch (regenerateError) {
      if (regenerateError instanceof WordPreviewConflictError) {
        setError(regenerateError.message);
      } else {
        setError(regenerateError instanceof Error ? regenerateError.message : '重新生成预览失败');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleExport = async () => {
    if (dirty) {
      const confirmed = await confirmAsync({
        title: '先保存预览修改？',
        description: '当前预览还有未保存的修改。导出将下载已保存的预览稿；要带上这次修改，请先保存。',
        confirmText: '保存并导出',
        cancelText: '取消',
      });
      if (!confirmed) return;
      const saved = await handleSave();
      if (!saved) return;
    }
    await onExport();
  };

  const handleOpenChange = async (nextOpen: boolean) => {
    if (nextOpen || !dirty) {
      onOpenChange(nextOpen);
      return;
    }
    const confirmed = await confirmAsync({
      title: '放弃未保存的预览修改？',
      description: '关闭后，这次尚未保存的修改会丢失，已保存的预览稿不受影响。',
      confirmText: '放弃修改',
      cancelText: '继续编辑',
    });
    if (confirmed) onOpenChange(false);
  };

  const groups = state ? groupBlocks(state.document.blocks) : [];
  const blankCount = state?.document.blocks.filter((block) => {
    const text = state.drafts[block.id] ?? block.text;
    return block.editable && !String(text || '').replace(/\s+/g, '');
  }).length || 0;
  const placeholderCount = state?.document.blocks.filter((block) => {
    const text = state.drafts[block.id] ?? block.text;
    return block.editable && block.placeholder && String(text || '').replace(/\s+/g, '');
  }).length || 0;

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { void handleOpenChange(next); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="content-regenerate-modal" />
          <Dialog.Content className="word-preview-dialog" aria-describedby="word-preview-dialog-desc">
            <div className="export-template-select-head">
              <div>
                <span className="section-kicker">正文生成</span>
                <Dialog.Title>Word 预览</Dialog.Title>
                <Dialog.Description id="word-preview-dialog-desc">
                  这里显示的是即将导出的官方格式 Word，不是章节 Markdown。可直接改空白栏位，保存后再导出。
                </Dialog.Description>
              </div>
              <Dialog.Close className="detail-help-close" type="button" aria-label="关闭 Word 预览" disabled={loading || saving || exporting}>×</Dialog.Close>
            </div>

            {state ? (
              <div className="word-preview-summary">
                <p>{summarizeMeta(state.meta)}</p>
                <p>
                  {state.meta.hasEdits ? '已保存过手工修改，导出将使用这份预览稿。' : '尚未手工保存修改。'}
                  {dirty ? ' 当前还有未保存的修改。' : ''}
                  {blankCount || placeholderCount
                    ? ` 仍有 ${blankCount} 处空白、${placeholderCount} 处占位符可继续补全。`
                    : ''}
                </p>
                {state.meta.warnings.length > 0 && (
                  <div className="export-warning-list">
                    {state.meta.warnings.slice(0, 4).map((warning) => <small key={warning}>{warning}</small>)}
                    {state.meta.warnings.length > 4 && <small>还有 {state.meta.warnings.length - 4} 条提示，请在预览中逐项核对。</small>}
                  </div>
                )}
              </div>
            ) : null}

            {confirm ? (
              <div className="word-preview-confirm" role="alertdialog" aria-labelledby="word-preview-confirm-title">
                <div>
                  <strong id="word-preview-confirm-title">{confirm.title}</strong>
                  <p>{confirm.description}</p>
                </div>
                <div className="word-preview-confirm-actions">
                  <button type="button" className="secondary-action" onClick={() => closeConfirm(false)}>{confirm.cancelText}</button>
                  <button type="button" className="primary-action" onClick={() => closeConfirm(true)}>{confirm.confirmText}</button>
                </div>
              </div>
            ) : null}

            <div className="word-preview-canvas" aria-label="官方格式 Word 预览">
              {loading && <div className="export-template-select-empty"><strong>正在生成预览</strong><span>请稍候，正在按原始投标文件格式编译 Word。</span></div>}
              {!loading && error && !state && (
                <div className="export-template-select-empty">
                  <strong>无法打开 Word 预览</strong>
                  <span>{error}</span>
                  <button type="button" className="secondary-action" onClick={() => { void loadOrCreate(false); }}>重试</button>
                </div>
              )}
              {!loading && state && (
                <div className="word-preview-page">
                  {groups.map((group, index) => {
                    if (group.type === 'paragraph') {
                      const block = group.block;
                      const value = state.drafts[block.id] ?? block.text;
                      const className = [
                        'word-preview-paragraph',
                        block.blank && !(value || '').trim() ? 'is-blank' : '',
                        block.placeholder && value === block.text ? 'is-placeholder' : '',
                      ].filter(Boolean).join(' ');
                      return (
                        <div key={block.id} className={className}>
                          <AutoTextarea
                            value={value}
                            readOnly={!block.editable || loading || saving}
                            heading={isHeadingStyle(block.styleId, block.text)}
                            ariaLabel={block.location || '段落'}
                            onChange={(next) => setState((prev) => prev ? { ...prev, drafts: { ...prev.drafts, [block.id]: next } } : prev)}
                          />
                        </div>
                      );
                    }
                    return (
                      <table key={group.tableId || `table-${index}`} className="word-preview-table">
                        <tbody>
                          {group.rows.map((row, rowIndex) => (
                            <tr key={`${group.tableId}-r-${rowIndex}`}>
                              {row.map((cell) => {
                                const value = state.drafts[cell.id] ?? cell.text;
                                const className = [
                                  cell.blank && !(value || '').trim() ? 'is-blank' : '',
                                  cell.placeholder && value === cell.text ? 'is-placeholder' : '',
                                ].filter(Boolean).join(' ');
                                return (
                                  <td key={cell.id} className={className || undefined}>
                                    <AutoTextarea
                                      value={value}
                                      readOnly={!cell.editable || loading || saving}
                                      ariaLabel={cell.location || '表格单元格'}
                                      onChange={(next) => setState((prev) => prev ? { ...prev, drafts: { ...prev.drafts, [cell.id]: next } } : prev)}
                                    />
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    );
                  })}
                </div>
              )}
              {!loading && error && state ? <p className="word-preview-error">{error}</p> : null}
            </div>

            <div className="content-regenerate-actions export-template-select-actions">
              <button type="button" className="secondary-action" onClick={() => { void handleRegenerate(); }} disabled={loading || saving || exporting}>重新生成预览</button>
              <div className="word-preview-actions-right">
                <button type="button" className="secondary-action" onClick={() => { void handleSave(); }} disabled={!state || !dirty || loading || saving || exporting}>{saving ? '保存中...' : '保存'}</button>
                <button type="button" className="primary-action" onClick={() => { void handleExport(); }} disabled={!state || loading || saving || exporting}>{exporting ? '导出中...' : '导出 Word'}</button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
  );
}
