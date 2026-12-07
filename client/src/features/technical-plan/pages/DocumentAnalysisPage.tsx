import { useEffect, useState } from 'react';
import { isLibreOfficeRequiredMessage, MarkdownFullscreenViewer, MarkdownRenderer, useDocumentParseNotice, useToast } from '../../../shared/ui';
import { useConfirmAction } from '../hooks/useConfirmAction';
import type { FileParserProvider } from '../../../shared/types';
import type { TechnicalPlanOriginalPlanFile, TechnicalPlanState, TechnicalPlanTenderFile, TechnicalPlanTenderSourceFile, TechnicalPlanWorkflowKind } from '../types';
import WorkflowRefreshButton from '../components/WorkflowRefreshButton';

type TechnicalPlanUploadBusy = 'tender' | 'originalPlan' | 'rebuild' | null;

const parserLabels: Record<FileParserProvider, string> = {
  local: '本地解析',
  mineru: 'MinerU',
};

const documentLabels = {
  tender: '招标文件',
  originalPlan: '原方案',
};

function DocumentFilePill({ file }: { file: TechnicalPlanTenderFile | TechnicalPlanOriginalPlanFile }) {
  return (
    <div className="technical-document-file-pill">
      <div className="technical-document-file-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" focusable="false">
          <path
            fill="currentColor"
            fillRule="evenodd"
            d="M7 3.25h6.2L18.75 8.8V19A1.75 1.75 0 0 1 17 20.75H7A1.75 1.75 0 0 1 5.25 19V5A1.75 1.75 0 0 1 7 3.25Zm5.7 1.6v4.35h4.35L12.7 4.85Z"
          />
        </svg>
      </div>
      <div className="technical-document-file-info">
        <strong>{file.fileName}</strong>
        <span>{`${file.markdownChars} 字`}</span>
      </div>
    </div>
  );
}

interface DocumentAnalysisPageProps {
  workflowKind: TechnicalPlanWorkflowKind;
  tenderFile: TechnicalPlanTenderFile | null;
  tenderFiles: TechnicalPlanTenderSourceFile[];
  tenderMarkdown: string;
  originalPlanFile: TechnicalPlanOriginalPlanFile | null;
  originalPlanMarkdown: string;
  hasGeneratedOutline: boolean;
  onRefresh: () => void;
  onFileImported: (state: TechnicalPlanState, markdown: string) => void;
  onOriginalPlanImported: (state: TechnicalPlanState, markdown: string) => void;
}

function DocumentAnalysisPage({
  workflowKind,
  tenderFile,
  tenderFiles,
  tenderMarkdown,
  originalPlanFile,
  originalPlanMarkdown,
  hasGeneratedOutline,
  onRefresh,
  onFileImported,
  onOriginalPlanImported,
}: DocumentAnalysisPageProps) {
  const [configuredParserLabel, setConfiguredParserLabel] = useState(parserLabels.local);
  const [busy, setBusy] = useState<TechnicalPlanUploadBusy>(null);
  const [pendingFileNames, setPendingFileNames] = useState<string[]>([]);
  const [parseElapsedSeconds, setParseElapsedSeconds] = useState(0);
  const [parseStartedAt, setParseStartedAt] = useState<number | null>(null);
  const [activeDocumentTab, setActiveDocumentTab] = useState('tender');
  const [tenderSourceMarkdowns, setTenderSourceMarkdowns] = useState<Record<string, string>>({});
  const [loadingTenderSourceId, setLoadingTenderSourceId] = useState('');
  const { showToast } = useToast();
  const { showDocumentParseNotice } = useDocumentParseNotice();
  const { confirmAsync: confirmWipeAction, dialogElement: wipeConfirmDialog } = useConfirmAction();
  const isExpansionWorkflow = workflowKind === 'existing-plan-expansion';
  const isBusy = busy !== null;
  const firstTenderSourceId = tenderFiles[0]?.id || '';

  useEffect(() => {
    if (!busy || !parseStartedAt) {
      setParseElapsedSeconds(0);
      return;
    }
    const updateElapsed = () => setParseElapsedSeconds(Math.floor((Date.now() - parseStartedAt) / 1000));
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [busy, parseStartedAt]);

  const parseStage = !parseStartedAt
    ? '等待选择文件'
    : `正在使用${configuredParserLabel}提取文本和表格，并保存解析结果`;
  const parseFilesText = pendingFileNames.length ? pendingFileNames.join('、') : '等待选择文件';

  useEffect(() => {
    let mounted = true;

    const loadParserConfig = async () => {
      if (!window.yibiao) {
        return;
      }

      try {
        const config = await window.yibiao.config.load();
        if (mounted) {
          setConfiguredParserLabel(parserLabels[config.file_parser.provider] || parserLabels.local);
        }
      } catch (error) {
        showToast(error instanceof Error ? error.message : '读取文件解析配置失败', 'error');
      }
    };

    loadParserConfig();

    return () => {
      mounted = false;
    };
  }, [showToast]);

  useEffect(() => {
    if (isExpansionWorkflow) return;
    if (!firstTenderSourceId) {
      setActiveDocumentTab('tender');
      return;
    }
    const activeTenderSourceId = activeDocumentTab.startsWith('tender:') ? activeDocumentTab.slice('tender:'.length) : '';
    if (!activeTenderSourceId || !tenderFiles.some((file) => file.id === activeTenderSourceId)) {
      setActiveDocumentTab(`tender:${firstTenderSourceId}`);
    }
  }, [activeDocumentTab, firstTenderSourceId, isExpansionWorkflow, tenderFiles]);

  useEffect(() => {
    if (activeDocumentTab.startsWith('tender:')) return;
    if (activeDocumentTab === 'originalPlan') return;
    if (firstTenderSourceId) {
      setActiveDocumentTab(`tender:${firstTenderSourceId}`);
    }
  }, [activeDocumentTab, firstTenderSourceId]);

  useEffect(() => {
    if (!activeDocumentTab.startsWith('tender:')) return;
    const sourceId = activeDocumentTab.slice('tender:'.length);
    if (!sourceId || tenderSourceMarkdowns[sourceId] !== undefined) return;
    let mounted = true;
    setLoadingTenderSourceId(sourceId);
    window.yibiao?.technicalPlan.readTenderSourceMarkdown(sourceId).then((markdown) => {
      if (mounted) {
        setTenderSourceMarkdowns((prev) => ({ ...prev, [sourceId]: markdown || '' }));
      }
    }).catch((error) => {
      if (mounted) showToast(error instanceof Error ? error.message : '读取招标文件正文失败', 'error');
    }).finally(() => {
      if (mounted) setLoadingTenderSourceId((current) => (current === sourceId ? '' : current));
    });
    return () => {
      mounted = false;
    };
  }, [activeDocumentTab, showToast, tenderSourceMarkdowns]);

  const importTenderDocument = async () => {
    if (hasGeneratedOutline) {
      const ok = await confirmWipeAction({
        title: '替换招标文件将清空现有进度',
        description: '替换招标文件会清除已生成的目录与全部正文，并重置到招标解析步骤。此操作不可撤销。是否继续？',
        confirmText: '确认替换',
      });
      if (!ok) {
        return;
      }
    }

    try {
      setBusy('tender');
      setParseStartedAt(null);
      setPendingFileNames([]);
      const result = await window.yibiao?.technicalPlan.importTenderDocument((files) => {
        if (files.length > 0) setParseStartedAt(Date.now());
        setPendingFileNames(files.map((file) => file.name));
      });

      if (!result?.success) {
        const message = result?.message || '未导入文件';
        if (isLibreOfficeRequiredMessage(message)) {
          showDocumentParseNotice(message);
          return;
        }
        showToast(message, message === '已取消选择' ? 'info' : 'error');
        return;
      }

      if (!result.state || !result.markdown) {
        showToast('招标文件解析结果为空', 'error');
        return;
      }

      onFileImported(result.state, result.markdown);
      const firstSource = result.state.tenderFiles?.[0];
      if (firstSource) {
        setTenderSourceMarkdowns(result.state.tenderFiles?.length === 1 ? { [firstSource.id]: result.markdown } : {});
        setActiveDocumentTab(`tender:${firstSource.id}`);
      }
      showToast(result.message || '招标文件已导入', 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '文件解析失败';
      if (isLibreOfficeRequiredMessage(message)) {
        showDocumentParseNotice(message);
        return;
      }
      showToast(message, 'error');
    } finally {
      setBusy(null);
      setParseStartedAt(null);
      setPendingFileNames([]);
    }
  };

  const rebuildTenderArtifacts = async () => {
    if (!tenderFile) {
      showToast('请先导入招标文件，再补建索引。', 'error');
      return;
    }
    const ok = await confirmWipeAction({
      title: '补建索引，保留已有目录和正文',
      description: '将基于已导入的招标文件补建分块索引、版面产物，并按最新规则更新本项目招标库切条。不会清空已生成的目录和正文。若要替换招标文件本身，请仍使用「替换」，那会清空目录与正文。',
      confirmText: '开始补建',
    });
    if (!ok) return;
    try {
      setBusy('rebuild');
      setParseStartedAt(Date.now());
      setPendingFileNames([tenderFile.fileName || '招标文件']);
      const result = await window.yibiao?.technicalPlan.rebuildTenderArtifacts();
      if (!result?.success) {
        showToast(result?.message || '补建索引失败', 'error');
        return;
      }
      if (result.state) {
        onFileImported(result.state, result.markdown || tenderMarkdown);
      }
      showToast(result.message || '已补建索引，已有目录和正文均保留。', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '补建索引失败', 'error');
    } finally {
      setBusy(null);
      setParseStartedAt(null);
      setPendingFileNames([]);
    }
  };

  const importOriginalPlanDocument = async () => {
    if (hasGeneratedOutline) {
      const ok = await confirmWipeAction({
        title: '重新导入原始方案将清空现有进度',
        description: '重新导入原始方案会清除已生成的目录与全部正文，并重置到招标解析步骤。此操作不可撤销。是否继续？',
        confirmText: '确认重新导入',
      });
      if (!ok) {
        return;
      }
    }

    try {
      setBusy('originalPlan');
      setParseStartedAt(null);
      setPendingFileNames([]);
      const result = await window.yibiao?.technicalPlan.importOriginalPlanDocument((files) => {
        if (files.length > 0) setParseStartedAt(Date.now());
        setPendingFileNames(files.map((file) => file.name));
      });

      if (!result?.success) {
        const message = result?.message || '未导入文件';
        if (isLibreOfficeRequiredMessage(message)) {
          showDocumentParseNotice(message);
          return;
        }
        showToast(message, message === '已取消选择' ? 'info' : 'error');
        return;
      }

      if (!result.state || !result.markdown) {
        showToast('原方案解析结果为空', 'error');
        return;
      }

      onOriginalPlanImported(result.state, result.markdown);
      setActiveDocumentTab('originalPlan');
      showToast(result.message || '原方案已导入', 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '文件解析失败';
      if (isLibreOfficeRequiredMessage(message)) {
        showDocumentParseNotice(message);
        return;
      }
      showToast(message, 'error');
    } finally {
      setBusy(null);
      setParseStartedAt(null);
      setPendingFileNames([]);
    }
  };

  const selectedSectionTitle = tenderFile?.selectedSectionTitle;
  const hasSectionHint = Boolean(selectedSectionTitle);
  const activeTenderSource = activeDocumentTab.startsWith('tender:')
    ? tenderFiles.find((file) => file.id === activeDocumentTab.slice('tender:'.length)) || null
    : null;
  const visibleDocumentTab = activeDocumentTab === 'originalPlan' ? 'originalPlan' : 'tender';
  const activeFile = visibleDocumentTab === 'originalPlan' ? originalPlanFile : activeTenderSource || tenderFile;
  const activeMarkdown = visibleDocumentTab === 'originalPlan'
    ? originalPlanMarkdown
    : activeTenderSource
      ? tenderSourceMarkdowns[activeTenderSource.id] || ''
      : tenderMarkdown;
  const readerEmptyText = visibleDocumentTab === 'originalPlan'
    ? '请上传一份已经写好的技术方案，页面会在这里展示解析后的 Markdown 正文。'
    : '当前步骤只负责把招标文件解析成 Markdown。下一步再基于这里的 Markdown 内容进行 AI 标书理解。';
  const documentTabs = [
    ...(tenderFiles.length ? tenderFiles.map((file, index) => ({ id: `tender:${file.id}`, label: `招标文件${index + 1}` })) : [{ id: 'tender', label: '招标文件' }]),
    ...(isExpansionWorkflow ? [{ id: 'originalPlan', label: '原方案' }] : []),
  ];
  const hasDocumentTabs = isExpansionWorkflow || tenderFiles.length > 1;
  const activeTenderSourceLoading = activeTenderSource && loadingTenderSourceId === activeTenderSource.id;

  return (
    <div className={`plan-step-body document-analysis-page technical-document-page${hasSectionHint ? ' has-section-hint' : ''}${hasDocumentTabs ? ' has-document-tabs' : ''}`}>
      <section className="technical-document-upload-board">
        <div className="technical-document-page-title">
          <div>
            <span className="section-kicker">STEP 01</span>
            <h2>选择标书</h2>
            <p>默认解析方案：{configuredParserLabel}</p>
          </div>
          <WorkflowRefreshButton onClick={onRefresh} />
        </div>

        <div className="technical-document-upload-stack">
          <article className="technical-document-upload-row">
            <div className="technical-document-upload-label">
              <span>01</span>
              <strong>招标文件</strong>
            </div>
            <div className="technical-document-upload-content">
              {busy === 'tender' || busy === 'rebuild' ? (
                <div className="technical-document-parse-progress" role="status" aria-live="polite">
                  <span className="technical-document-parse-spinner" aria-hidden="true" />
                  <div>
                    <strong>{busy === 'rebuild' ? '正在补建索引' : '正在上传并解析'}</strong>
                    {parseStartedAt ? (
                      <span>{parseFilesText} · 已耗时 {parseElapsedSeconds} 秒</span>
                    ) : pendingFileNames.length ? (
                      <span>{parseFilesText}</span>
                    ) : null}
                  </div>
                </div>
              ) : tenderFile ? (
                <DocumentFilePill file={tenderFile} />
              ) : (
                <div className="technical-document-empty-upload">
                  <strong>等待招标文件</strong>
                  <span>用于解析项目概况、技术要求、评分项和后续正文约束。可一次选择多个文件；若技术要求是单独文件，请与主招标文件一起选中上传，解析时会纳入「技术要求」。单独的技术要求文件不会覆盖主招标文件的投标文件格式套版。</span>
                </div>
              )}
            </div>
            <div className="technical-document-upload-actions">
              <button type="button" className="primary-action" onClick={() => void importTenderDocument()} disabled={isBusy} title="可一次选择多个文件，主招标文件与单独的技术要求文件请一起选中">
                {busy === 'tender' ? '上传中...' : tenderFile ? '替换' : '上传'}
              </button>
              {tenderFile ? (
                <button type="button" className="secondary-action" onClick={() => void rebuildTenderArtifacts()} disabled={isBusy} title="补建索引，保留已有目录和正文">
                  {busy === 'rebuild' ? '补建中...' : '补建索引，保留已有目录和正文'}
                </button>
              ) : null}
            </div>
          </article>

          {isExpansionWorkflow && (
            <article className="technical-document-upload-row original-plan-row">
              <div className="technical-document-upload-label">
                <span>02</span>
                <strong>原方案</strong>
              </div>
              <div className="technical-document-upload-content">
                {busy === 'originalPlan' ? (
                  <div className="technical-document-parse-progress" role="status" aria-live="polite">
                    <span className="technical-document-parse-spinner" aria-hidden="true" />
                    <div>
                      <strong>{parseStage}</strong>
                      <span>{parseFilesText} · 已耗时 {parseElapsedSeconds} 秒</span>
                    </div>
                  </div>
                ) : originalPlanFile ? (
                  <DocumentFilePill file={originalPlanFile} />
                ) : (
                  <div className="technical-document-empty-upload">
                    <strong>等待原方案</strong>
                    <span>上传已经写好的技术方案，后续用于优化和扩充。</span>
                  </div>
                )}
              </div>
              <div className="technical-document-upload-actions">
                <button type="button" className="primary-action" onClick={() => void importOriginalPlanDocument()} disabled={isBusy}>
                  {busy === 'originalPlan' ? '解析中...' : originalPlanFile ? '替换' : '上传'}
                </button>
              </div>
            </article>
          )}
        </div>
      </section>

      {selectedSectionTitle && (
        <section className="analysis-section-hint">
          <strong>投标范围：</strong>
          <span>{selectedSectionTitle}</span>
        </section>
      )}

      {hasDocumentTabs && (
        <div className="document-switch-tabs" role="tablist" aria-label="技术方案文件正文切换">
          {documentTabs.map((tab) => {
            const isActive = tab.id === activeDocumentTab;
            return (
              <button
                type="button"
                className={`document-switch-tab${isActive ? ' is-active' : ''}`}
                role="tab"
                aria-selected={isActive}
                aria-controls={`technical-document-panel-${tab.id}`}
                id={`document-switch-tab-${tab.id}`}
                key={tab.id}
                onClick={() => setActiveDocumentTab(tab.id)}
              >
                <strong>{tab.label}</strong>
              </button>
            );
          })}
        </div>
      )}

      <section
        className="technical-document-reader-card analysis-markdown-card"
        role={hasDocumentTabs ? 'tabpanel' : undefined}
        id={hasDocumentTabs ? `technical-document-panel-${activeDocumentTab}` : undefined}
        aria-labelledby={hasDocumentTabs ? `document-switch-tab-${activeDocumentTab}` : undefined}
      >
        <div className="analysis-result-head technical-document-reader-head">
          <strong>{documentLabels[visibleDocumentTab]}内容</strong>
          <span>{activeFile ? `${activeFile.fileName} · ${activeFile.markdownChars} 字` : '等待上传'}</span>
        </div>

        {activeTenderSourceLoading ? (
          <div className="markdown-empty-state">
            <strong>正在读取招标文件正文...</strong>
            <p>文件较大时需要稍等片刻。</p>
          </div>
        ) : activeMarkdown ? (
          <MarkdownFullscreenViewer title={`${documentLabels[visibleDocumentTab]}全屏预览`}>
            <MarkdownRenderer>
              {activeMarkdown}
            </MarkdownRenderer>
          </MarkdownFullscreenViewer>
        ) : (
          <div className="markdown-empty-state">
            <strong>尚未导入{documentLabels[visibleDocumentTab]}</strong>
            <p>{readerEmptyText}</p>
          </div>
        )}
      </section>

      {wipeConfirmDialog}
    </div>
  );
}

export default DocumentAnalysisPage;
