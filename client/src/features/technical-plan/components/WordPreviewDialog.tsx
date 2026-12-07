import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  createWordPreview,
  getWordPreview,
  saveWordPreview,
  WordPreviewConflictError,
  type WordPreviewDocument,
  type WordPreviewEdit,
  type WordPreviewMeta,
} from '../../../shared/api/export';
import { buildPreviewPages, estimatePreviewChunkHeight, getVisiblePreviewRange } from '../utils/wordPreviewPages';
import { splitExportWarnings, unresolvedOfficialSlotsSummary } from '../utils/wordPreviewPendingSlots';

interface WordPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onExport: () => Promise<void> | void;
  exporting?: boolean;
  exportFormat?: unknown;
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

function PreviewChunk({
  index,
  onHeight,
  children,
}: {
  index: number;
  onHeight: (index: number, height: number) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === 'undefined') {
      if (node) onHeight(index, node.offsetHeight);
      return undefined;
    }
    const report = () => onHeight(index, node.offsetHeight);
    report();
    const observer = new ResizeObserver(report);
    observer.observe(node);
    return () => observer.disconnect();
  }, [index, onHeight]);
  return <div ref={ref} data-preview-chunk={index}>{children}</div>;
}

function summarizeMeta(meta: WordPreviewMeta): string {
  if (!meta.usedOfficialTemplate) return '已按当前目录汇总正文。以下为内容校对视图，实际表格合并、分页和版式以下载的 Word 为准。';
  const parts = [
    `已写入 ${meta.filledCount} 个正文小节`,
    `${meta.filledFixedCount} 个固定栏位`,
    `${meta.filledTableCellCount} 个表格单元格`,
  ];
  return `${parts.join('，')}。`;
}

export default function WordPreviewDialog({ open, onOpenChange, onExport, exporting, exportFormat }: WordPreviewDialogProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [staleEditedPreview, setStaleEditedPreview] = useState(false);
  const [state, setState] = useState<PreviewState | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const measuredHeightsRef = useRef<(number | undefined)[]>([]);
  const heightFrameRef = useRef<number | null>(null);
  const rangeFrameRef = useRef<number | null>(null);
  const [heightVersion, setHeightVersion] = useState(0);
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 0 });
  const [pendingSlotsOpen, setPendingSlotsOpen] = useState(false);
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
      const existing = force ? null : await getWordPreview(exportFormat);
      const payload = existing || await createWordPreview({ force, exportFormat });
      setStaleEditedPreview(false);
      const drafts: Record<string, string> = {};
      for (const block of payload.document.blocks) drafts[block.id] = block.text;
      setState({ meta: payload.meta, document: payload.document, drafts });
      measuredHeightsRef.current = [];
      setViewport({ scrollTop: 0, height: canvasRef.current?.clientHeight || 0 });
      if (canvasRef.current) canvasRef.current.scrollTop = 0;
    } catch (loadError) {
      setStaleEditedPreview(loadError instanceof WordPreviewConflictError && loadError.code === 'preview_stale');
      setError(loadError instanceof Error ? loadError.message : '无法生成 Word 预览');
    } finally {
      setLoading(false);
    }
  }, [exportFormat]);

  useEffect(() => {
    if (!open) {
      setError('');
      setPendingSlotsOpen(false);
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
    if (state?.meta.hasEdits || dirty || staleEditedPreview) {
      const confirmed = await confirmAsync({
        title: '重新生成预览？',
          description: '重新生成会按最新正文生成 Word，并覆盖当前已保存或未保存的预览修改。',
        confirmText: '重新生成',
        cancelText: '取消',
      });
      if (!confirmed) return;
    }
    try {
      setLoading(true);
      setError('');
      const payload = await createWordPreview({ force: true, exportFormat });
      setStaleEditedPreview(false);
      applyPayload(payload);
      measuredHeightsRef.current = [];
      setViewport({ scrollTop: 0, height: canvasRef.current?.clientHeight || 0 });
      if (canvasRef.current) canvasRef.current.scrollTop = 0;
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

  const pages = useMemo(() => buildPreviewPages(state?.document.blocks || []), [state?.document.blocks]);
  const chunkHeights = useMemo(() => pages.map((groups, index) => measuredHeightsRef.current[index] || estimatePreviewChunkHeight(groups)), [pages, heightVersion]);
  const visibleRange = useMemo(() => getVisiblePreviewRange({
    chunkHeights,
    scrollTop: viewport.scrollTop,
    viewportHeight: viewport.height,
  }), [chunkHeights, viewport.height, viewport.scrollTop]);

  const visibleStartRef = useRef(0);
  visibleStartRef.current = visibleRange.start;

  const setChunkHeight = useCallback((index: number, height: number) => {
    if (!(height > 0)) return;
    const previous = measuredHeightsRef.current[index];
    if (previous != null && Math.abs(previous - height) < 1) return;
    const delta = height - (previous || estimatePreviewChunkHeight(pages[index] || []));
    measuredHeightsRef.current[index] = height;
    const canvas = canvasRef.current;
    if (canvas && delta && index < visibleStartRef.current) {
      canvas.scrollTop += delta;
    }
    if (heightFrameRef.current != null) return;
    heightFrameRef.current = window.requestAnimationFrame(() => {
      heightFrameRef.current = null;
      setHeightVersion((value) => value + 1);
      if (canvasRef.current) {
        setViewport({ scrollTop: canvasRef.current.scrollTop, height: canvasRef.current.clientHeight });
      }
    });
  }, [pages]);

  const syncViewport = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const next = { scrollTop: canvas.scrollTop, height: canvas.clientHeight };
    setViewport((prev) => (Math.abs(prev.scrollTop - next.scrollTop) < 1 && Math.abs(prev.height - next.height) < 1 ? prev : next));
  }, []);

  const handleCanvasScroll = useCallback(() => {
    if (rangeFrameRef.current != null) return;
    rangeFrameRef.current = window.requestAnimationFrame(() => {
      rangeFrameRef.current = null;
      syncViewport();
    });
  }, [syncViewport]);

  const hasDocument = Boolean(state);
  useEffect(() => {
    syncViewport();
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => syncViewport());
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [syncViewport, open, loading, hasDocument]);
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
                  {state?.meta.usedOfficialTemplate
                    ? '当前文件沿用原始 Word 模板。可编辑栏位并保存；最终分页与排版请在 Word 中核对。'
                    : '当前文件按目录和正文重新排版，未保留 PDF 原稿版式。可编辑并保存；最终分页与排版请在 Word 中核对。'}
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
                {state.meta.unresolvedFixedLabels.length > 0 && (
                  <details
                    className="word-preview-pending-slots"
                    open={pendingSlotsOpen}
                    onToggle={(event) => setPendingSlotsOpen((event.currentTarget as HTMLDetailsElement).open)}
                  >
                    <summary>{unresolvedOfficialSlotsSummary(state.meta.unresolvedFixedLabels)}</summary>
                    <ul>
                      {state.meta.unresolvedFixedLabels.map((label, index) => (
                        <li key={`${index}-${label}`}>{label}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {state.meta.warnings.length > 0 && (() => {
                  const { incompleteWarnings, otherWarnings } = splitExportWarnings(state.meta.warnings);
                  return (
                    <>
                      {incompleteWarnings.map((warning) => (
                        <div key={warning} className="word-preview-incomplete-banner" role="status">
                          <strong>未完成稿</strong>
                          <p>{warning}</p>
                        </div>
                      ))}
                      {otherWarnings.length > 0 && (
                        <div className="export-warning-list">
                          {otherWarnings.slice(0, 4).map((warning) => <small key={warning}>{warning}</small>)}
                          {otherWarnings.length > 4 && <small>还有 {otherWarnings.length - 4} 条提示，请在预览中逐项核对。</small>}
                        </div>
                      )}
                    </>
                  );
                })()}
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

            <div className="word-preview-canvas" ref={canvasRef} onScroll={handleCanvasScroll} aria-label="Word 内容预览">
              {loading && <div className="export-template-select-empty"><strong>正在生成预览</strong><span>正在汇总当前目录、正文和可用模板。</span></div>}
              {!loading && error && !state && (
                <div className="export-template-select-empty">
                  <strong>无法打开 Word 预览</strong>
                  <span>{error}</span>
                  {staleEditedPreview && <button type="button" className="primary-action" onClick={() => { void handleRegenerate(); }}>确认覆盖旧预览并重新生成</button>}
                  <button type="button" className="secondary-action" onClick={() => { void loadOrCreate(false); }}>重试</button>
                </div>
              )}
              {!loading && state && (
                <div className="word-preview-document">
                  {visibleRange.offsetBefore > 0 ? <div className="word-preview-spacer" style={{ height: visibleRange.offsetBefore }} aria-hidden="true" /> : null}
                  <div className="word-preview-page">
                  {pages.slice(Math.max(0, visibleRange.start), visibleRange.end + 1).map((groups, offset) => {
                    const chunkIndex = visibleRange.start + offset;
                    return (
                      <PreviewChunk key={chunkIndex} index={chunkIndex} onHeight={setChunkHeight}>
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
                      </PreviewChunk>
                    );
                  })}
                  </div>
                  {visibleRange.offsetAfter > 0 ? <div className="word-preview-spacer" style={{ height: visibleRange.offsetAfter }} aria-hidden="true" /> : null}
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
