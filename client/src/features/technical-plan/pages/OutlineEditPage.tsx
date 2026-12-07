import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, DragEvent } from 'react';
import { useToast } from '../../../shared/ui';
import { useConfirmAction } from '../hooks/useConfirmAction';
import type { BackgroundTaskState, SaveOutlineRequest, TechnicalPlanWorkflowKind } from '../types';
import type {
  OutlineData,
  OutlineExpansionMode,
  OutlineItem,
  ProposalStructureCoverage,
  ProposalStructureCoverageItem,
  ProposalStructureCoverageStatus,
} from '../../../shared/types';
import type { ExportFormatConfig } from '../../../shared/types/exportFormat';
import { DEFAULT_EXPORT_FORMAT } from '../../../shared/types/exportFormat';
import WorkflowRefreshButton from '../components/WorkflowRefreshButton';
import { formatOutlineTitle } from '../../../shared/utils/outlineNumbering';
import { isOutlineDisplayTarget as isVisibleOutlineItem, visibleOutlineItems, outlineDisplayIds, sourceHeadingTitle, inferSectionType, sectionTypeLabel } from '../utils/contentGenerationTargets';

interface OutlineEditPageProps {
  onRefresh: () => void;
  workflowKind: TechnicalPlanWorkflowKind;
  projectOverview: string;
  techRequirements: string;
  outlineExpansionMode: OutlineExpansionMode;
  referenceKnowledgeDocumentIds: string[];
  referenceKnowledgeItemIds: string[];
  templateStructure?: string;
  outlineData: OutlineData | null;
  task?: BackgroundTaskState;
  contentTaskStatus?: BackgroundTaskState['status'];
  onOutlineSaved: (request: SaveOutlineRequest) => Promise<void>;
  onSortGuardChange?: (guard: OutlineSortGuard | null) => void;
}

interface OutlineSortGuard {
  hasUnsavedSort: () => boolean;
  saveSort: () => Promise<void>;
  discardSort: () => void;
}

interface RenumberResult {
  outline: OutlineItem[];
  idMap: Record<string, string>;
}

interface OutlineLocation {
  parentId: string | null;
  level: number;
  index: number;
}

interface DropTargetState {
  itemId: string;
  position: 'before' | 'after';
  valid: boolean;
}

const outlineExpansionModeLabels: Record<OutlineExpansionMode, string> = {
  'original-only': '仅使用原方案目录',
  'ai-complement': 'AI基于原方案补充',
};
function collectOutlineIds(items: OutlineItem[], ids = new Set<string>()) {
  items.forEach((item) => {
    ids.add(item.id);
    if (item.children?.length) {
      collectOutlineIds(item.children, ids);
    }
  });
  return ids;
}

function collectVisibleOutlineIds(items: OutlineItem[], ids = new Set<string>()) {
  visibleOutlineItems(items).forEach((item) => {
    ids.add(item.id);
    if (item.children?.length) collectVisibleOutlineIds(item.children, ids);
  });
  return ids;
}

function collectRootIds(items: OutlineItem[]) {
  // Keep top-level document parts open by default; hidden fill fields and
  // fixed tables remain in the data for generation/export, not in this tree.
  return new Set(items.map((item) => item.id));
}

function collectCoverageByNodeId(coverage: ProposalStructureCoverage | null | undefined) {
  const map = new Map<string, ProposalStructureCoverageItem[]>();
  coverage?.items?.forEach((item) => {
    item.matches?.forEach((match) => {
      if (!match.node_id) return;
      const next = map.get(match.node_id) || [];
      next.push(item);
      map.set(match.node_id, next);
    });
  });
  return map;
}

function findOutlineAncestorIds(items: OutlineItem[], targetId: string, parents: string[] = []): string[] | null {
  for (const item of items) {
    if (item.id === targetId) {
      return parents;
    }
    if (item.children?.length) {
      const found = findOutlineAncestorIds(item.children, targetId, [...parents, item.id]);
      if (found) return found;
    }
  }
  return null;
}

function getCoverageStatusLabel(status: ProposalStructureCoverageStatus) {
  if (status === 'covered') return '已覆盖';
  if (status === 'repaired') return '已修复';
  if (status === 'partial') return '待复核';
  return '缺失';
}

function getCoverageStatusClass(status: ProposalStructureCoverageStatus) {
  return `is-${status}`;
}

function isCoverageItemMatchedToNode(item: ProposalStructureCoverageItem | null | undefined, nodeId: string) {
  return Boolean(item?.matches?.some((match) => match.node_id === nodeId));
}

function subtreeHasContent(item: OutlineItem): boolean {
  if (item.content?.trim()) {
    return true;
  }
  return Boolean(item.children?.some((child) => subtreeHasContent(child)));
}

function formatDuration(milliseconds: number) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const seconds = (totalSeconds % 60).toString().padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function renumberOutlineItemsWithIdMap(items: OutlineItem[], parentPrefix = ''): RenumberResult {
  const idMap: Record<string, string> = {};
  const outline = items.map((item, index) => {
    const id = parentPrefix ? `${parentPrefix}.${index + 1}` : `${index + 1}`;
    const childResult = item.children?.length ? renumberOutlineItemsWithIdMap(item.children, id) : null;
    idMap[item.id] = id;
    if (childResult) {
      Object.assign(idMap, childResult.idMap);
    }
    return {
      ...item,
      id,
      children: childResult?.outline,
    };
  });

  return { outline, idMap };
}

function createIdentityIdMap(items: OutlineItem[], idMap: Record<string, string> = {}) {
  items.forEach((item) => {
    idMap[item.id] = item.id;
    if (item.children?.length) {
      createIdentityIdMap(item.children, idMap);
    }
  });
  return idMap;
}

function composeIdMap(baseMap: Record<string, string>, stepMap: Record<string, string>) {
  return Object.fromEntries(Object.entries(baseMap).map(([oldId, currentId]) => [oldId, stepMap[currentId] || currentId]));
}

function findOutlineLocation(items: OutlineItem[], itemId: string, parentId: string | null = null, level = 0): OutlineLocation | null {
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item.id === itemId) {
      return { parentId, level, index };
    }
    if (item.children?.length) {
      const child = findOutlineLocation(item.children, itemId, item.id, level + 1);
      if (child) return child;
    }
  }
  return null;
}

function reorderSiblingItems(items: OutlineItem[], draggedId: string, targetId: string, position: 'before' | 'after') {
  const draggedIndex = items.findIndex((item) => item.id === draggedId);
  const targetIndex = items.findIndex((item) => item.id === targetId);
  if (draggedIndex < 0 || targetIndex < 0 || draggedIndex === targetIndex) {
    return items;
  }

  const next = [...items];
  const [dragged] = next.splice(draggedIndex, 1);
  const adjustedTargetIndex = next.findIndex((item) => item.id === targetId);
  const insertIndex = position === 'before' ? adjustedTargetIndex : adjustedTargetIndex + 1;
  next.splice(insertIndex, 0, dragged);
  return next;
}

function reorderOutlineSiblings(items: OutlineItem[], parentId: string | null, draggedId: string, targetId: string, position: 'before' | 'after'): OutlineItem[] {
  if (parentId === null) {
    return reorderSiblingItems(items, draggedId, targetId, position);
  }

  return items.map((item) => {
    if (item.id === parentId) {
      return {
        ...item,
        children: reorderSiblingItems(item.children || [], draggedId, targetId, position),
      };
    }
    return item.children?.length
      ? { ...item, children: reorderOutlineSiblings(item.children, parentId, draggedId, targetId, position) }
      : item;
  });
}

function updateOutlineItem(items: OutlineItem[], itemId: string, updater: (item: OutlineItem) => OutlineItem): OutlineItem[] {
  return items.map((item) => {
    if (item.id === itemId) {
      return updater(item);
    }

    return {
      ...item,
      children: item.children ? updateOutlineItem(item.children, itemId, updater) : undefined,
    };
  });
}

function deleteOutlineItem(items: OutlineItem[], itemId: string): OutlineItem[] {
  return items.flatMap((item) => {
    if (item.id === itemId) {
      return [];
    }

    return [{
      ...item,
      children: item.children ? deleteOutlineItem(item.children, itemId) : undefined,
    }];
  });
}

function findOutlineItem(items: OutlineItem[], itemId: string): OutlineItem | null {
  for (const item of items) {
    if (item.id === itemId) {
      return item;
    }
    const child = item.children ? findOutlineItem(item.children, itemId) : null;
    if (child) {
      return child;
    }
  }
  return null;
}

function OutlineEditPage({
  onRefresh,
  workflowKind,
  projectOverview,
  techRequirements,
  outlineExpansionMode,
  referenceKnowledgeDocumentIds,
  referenceKnowledgeItemIds,
  templateStructure,
  outlineData,
  task,
  contentTaskStatus,
  onOutlineSaved,
  onSortGuardChange,
}: OutlineEditPageProps) {
  const [expandedItems, setExpandedItems] = useState<Set<string>>(() => collectRootIds(visibleOutlineItems(outlineData?.outline)));
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [startingOutline, setStartingOutline] = useState(false);
  const [progressCollapsed, setProgressCollapsed] = useState(false);
  const [localStartAt, setLocalStartAt] = useState<number | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [sorting, setSorting] = useState(false);
  const [draftOutlineData, setDraftOutlineData] = useState<OutlineData | null>(null);
  const [exportFormat, setExportFormat] = useState<ExportFormatConfig>(DEFAULT_EXPORT_FORMAT);
  const [sortDirty, setSortDirty] = useState(false);
  const [savingSort, setSavingSort] = useState(false);
  const [draggingItemId, setDraggingItemId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTargetState | null>(null);
  const [coverageDialogOpen, setCoverageDialogOpen] = useState(false);
  const [activeCoverageIndex, setActiveCoverageIndex] = useState<number | null>(null);
  const logListRef = useRef<HTMLDivElement | null>(null);
  const progressFloorRef = useRef<{ taskId: string; value: number }>({ taskId: '', value: 0 });
  const sortIdMapRef = useRef<Record<string, string>>({});
  const { showToast } = useToast();
  const { confirmAsync: confirmOutlineAction, dialogElement: outlineConfirmDialog } = useConfirmAction();
  const activeOutlineData = sorting ? draftOutlineData : outlineData;
  const displayIds = useMemo(() => outlineDisplayIds(activeOutlineData?.outline), [activeOutlineData]);
  const selectedItem = activeOutlineData && selectedItemId ? findOutlineItem(activeOutlineData.outline, selectedItemId) : null;
  const proposalCoverage = task?.stats?.proposalStructureCoverage || null;
  const coverageByNodeId = useMemo(() => collectCoverageByNodeId(proposalCoverage), [proposalCoverage]);
  const activeCoverageItem = useMemo(
    () => proposalCoverage?.items?.find((item) => item.index === activeCoverageIndex) || null,
    [proposalCoverage, activeCoverageIndex],
  );
  const selectedCoverageItems = selectedItem ? coverageByNodeId.get(selectedItem.id) || [] : [];
  const taskRunning = task?.status === 'running';
  const taskFailed = task?.status === 'error';
  const generating = startingOutline || taskRunning;
  const isExpansionWorkflow = workflowKind === 'existing-plan-expansion';
  const contentMutationLocked = contentTaskStatus === 'running' || contentTaskStatus === 'pausing' || contentTaskStatus === 'paused';
  const outlineMutationLocked = generating || contentMutationLocked || savingSort;
  const progressLogs = task?.logs || [];
  const latestLog = progressLogs[progressLogs.length - 1];
  useEffect(() => {
    if (!task?.task_id) return;
    const next = Number(task.progress || 0);
    if (progressFloorRef.current.taskId !== task.task_id) {
      progressFloorRef.current = { taskId: task.task_id, value: next };
      return;
    }
    progressFloorRef.current.value = Math.max(progressFloorRef.current.value, next);
  }, [task?.task_id, task?.progress]);
  const trackedProgress = task && progressFloorRef.current.taskId === task.task_id
    ? Math.max(Number(task.progress || 0), progressFloorRef.current.value)
    : Number(task?.progress || 0);
  const progress = generating
    ? Math.max(5, Math.min(99, trackedProgress || 5))
    : taskFailed
      ? Math.max(0, Math.min(99, trackedProgress || 0))
      : outlineData || task?.status === 'success'
        ? 100
        : 0;
  const statusText = generating ? '运行中' : taskFailed ? '失败' : outlineData ? '已完成' : '未开始';
  const aiStatusTitle = generating ? 'AI 正在工作' : taskFailed ? '生成失败' : outlineData ? '目录已生成' : '等待生成';
  const statusMessage = taskFailed ? task?.error || latestLog || '目录生成失败，请查看开发者日志。' : latestLog || '点击生成目录后，这里会显示目录生成、审核和修正过程。';
  const startedAt = task?.started_at ? Date.parse(task.started_at) : NaN;
  const updatedAt = task?.updated_at ? Date.parse(task.updated_at) : NaN;
  const effectiveStartedAt = Number.isFinite(startedAt) ? startedAt : localStartAt;
  const elapsedText = generating && effectiveStartedAt ? `已运行 ${formatDuration(nowTick - effectiveStartedAt)}` : '';
  const staleText = generating && Number.isFinite(updatedAt) ? `最近更新 ${Math.floor(Math.max(0, nowTick - updatedAt) / 1000)} 秒前` : '';

  const focusCoverageItem = (item: ProposalStructureCoverageItem) => {
    setActiveCoverageIndex(item.index);
    const primaryMatch = item.matches?.[0];
    if (!primaryMatch?.node_id || !activeOutlineData?.outline?.length) {
      return;
    }
    const ancestorIds = findOutlineAncestorIds(activeOutlineData.outline, primaryMatch.node_id) || [];
    setExpandedItems((prev) => new Set([...prev, ...ancestorIds]));
    setSelectedItemId(primaryMatch.node_id);
  };

  const exportCoverageDetail = () => {
    if (!proposalCoverage) return;
    const blob = new Blob([JSON.stringify(proposalCoverage, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `响应方案覆盖矩阵-${proposalCoverage.source_title || 'STEP03'}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    let cancelled = false;
    window.yibiao?.config.load().then((cfg) => {
      if (cancelled) return;
      if (cfg?.export_format) {
        setExportFormat(cfg.export_format);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (activeOutlineData?.outline?.length) {
      const validIds = collectVisibleOutlineIds(activeOutlineData.outline);
      setExpandedItems((prev) => {
        const next = new Set([...prev].filter((id) => validIds.has(id)));
        return next.size || sorting ? next : collectRootIds(visibleOutlineItems(activeOutlineData.outline));
      });
      setSelectedItemId((prev) => (prev && validIds.has(prev) ? prev : visibleOutlineItems(activeOutlineData.outline)[0]?.id || null));
      return;
    }

    setExpandedItems(new Set());
    setSelectedItemId(null);
  }, [activeOutlineData]);

  useEffect(() => {
    if (task?.status) {
      setStartingOutline(false);
      if (task.status !== 'running') {
        setLocalStartAt(null);
      }
    }
  }, [task?.status]);

  useEffect(() => {
    if (!generating) {
      return;
    }

    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [generating]);

  useEffect(() => {
    if (logListRef.current) {
      logListRef.current.scrollTop = logListRef.current.scrollHeight;
    }
  }, [progressLogs.length]);

  const startOutlineGenerationFromToolbar = async () => {
    if (sorting) {
      showToast('请先保存当前目录排序', 'info');
      return;
    }
    const lockMessage = getMutationLockMessage();
    if (lockMessage) {
      showToast(lockMessage, 'info');
      return;
    }
    if (!projectOverview || !techRequirements) {
      showToast('请先完成招标文件解析', 'info');
      return;
    }

    if (outlineData?.outline?.length) {
      const ok = await confirmOutlineAction({
        title: '确认重新生成目录',
        description: '重新生成将清除当前目录及全部正文内容，并根据新配置重新生成。此操作不可撤销，是否继续？',
        confirmText: '重新生成',
      });
      if (!ok) {
        return;
      }
    }

    try {
      const startedNow = Date.now();
      setStartingOutline(true);
      setLocalStartAt(startedNow);
      setNowTick(startedNow);
      await window.yibiao?.tasks.startOutlineGeneration({
        reference_knowledge_document_ids: referenceKnowledgeDocumentIds,
        reference_knowledge_item_ids: referenceKnowledgeItemIds,
        outline_expansion_mode: isExpansionWorkflow ? outlineExpansionMode : 'ai-complement',
        mirror_procurement: true,
        template_structure: templateStructure || '',
      });
      showToast('目录生成任务已在后台启动', 'success');
    } catch (error) {
      setStartingOutline(false);
      setLocalStartAt(null);
      showToast(error instanceof Error ? error.message : '启动目录生成任务失败', 'error');
    }
  };

  const getMutationLockMessage = () => {
    if (generating) return '目录生成任务正在运行，当前目录暂不可编辑';
    if (contentMutationLocked) return '正文生成任务正在运行或暂停中，请结束后再调整目录';
    return '';
  };

  const saveOutlineChange = async (outline: OutlineItem[], reason: SaveOutlineRequest['reason'], affectedNodeIds: string[] = []) => {
    if (!outlineData) {
      return;
    }
    const lockMessage = getMutationLockMessage();
    if (lockMessage) {
      showToast(lockMessage, 'info');
      return;
    }

    const renumbered = renumberOutlineItemsWithIdMap(outline);
    await onOutlineSaved({
      outlineData: { ...outlineData, outline: renumbered.outline },
      reason,
      idMap: renumbered.idMap,
      affectedNodeIds,
    });
  };

  const startEditing = (item: OutlineItem) => {
    if (sorting || outlineMutationLocked) {
      return;
    }
    setSelectedItemId(item.id);
    setEditingItemId(item.id);
    setEditTitle(item.title);
    setEditDescription(item.description);
  };

  const saveEditing = async () => {
    if (!outlineData || !editingItemId || sorting || outlineMutationLocked) {
      return;
    }

    const existingItem = findOutlineItem(outlineData.outline, editingItemId);
    if (existingItem?.content?.trim()) {
      const ok = await confirmOutlineAction({
        title: '确认修改目录项',
        description: '修改后该章节正文将被清除，需在正文生成环节重新生成。其他章节不受影响。',
        confirmText: '确认修改',
      });
      if (!ok) {
        return;
      }
    }

    try {
      await saveOutlineChange(updateOutlineItem(outlineData.outline, editingItemId, (item) => ({
        ...item,
        title: editTitle.trim() || item.title,
        description: editDescription.trim(),
      })), 'edit', [editingItemId]);
      setEditingItemId(null);
      showToast('目录项已更新，相关正文已清空', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存目录项失败', 'error');
    }
  };

  const addRootItem = async () => {
    if (!outlineData || sorting || outlineMutationLocked) {
      return;
    }

    const newItem: OutlineItem = {
      id: `${outlineData.outline.length + 1}`,
      title: '新目录项',
      description: '请编辑描述',
    };
    try {
      await saveOutlineChange([...outlineData.outline, newItem], 'add-root');
      setSelectedItemId(newItem.id);
      setEditingItemId(newItem.id);
      setEditTitle(newItem.title);
      setEditDescription(newItem.description);
      showToast('一级目录已添加', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '添加一级目录失败', 'error');
    }
  };

  const addChildItem = async (parentId: string) => {
    if (!outlineData || sorting || outlineMutationLocked) {
      return;
    }

    const parent = findOutlineItem(outlineData.outline, parentId);
    const nextIndex = (parent?.children?.length || 0) + 1;
    const newItem: OutlineItem = {
      id: `${parentId}.${nextIndex}`,
      title: '新目录项',
      description: '请编辑描述',
    };

    try {
      await saveOutlineChange(updateOutlineItem(outlineData.outline, parentId, (item) => ({
        ...item,
        children: [...(item.children || []), newItem],
      })), 'add-child', [parentId]);
      setExpandedItems((prev) => new Set(prev).add(parentId));
      setSelectedItemId(newItem.id);
      setEditingItemId(newItem.id);
      setEditTitle(newItem.title);
      setEditDescription(newItem.description);
      showToast('子目录已添加，父目录正文已清空', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '添加子目录失败', 'error');
    }
  };

  const removeItem = async (itemId: string) => {
    if (!outlineData || sorting || outlineMutationLocked) {
      return;
    }
    const removedItem = findOutlineItem(outlineData.outline, itemId);
    const removedIds = removedItem ? [...collectOutlineIds([removedItem])] : [itemId];
    if (removedItem && subtreeHasContent(removedItem)) {
      const ok = await confirmOutlineAction({
        title: '确认删除目录项',
        description: '删除将移除该章节及其全部子项与正文内容，且不可恢复。是否继续？',
        confirmText: '确认删除',
      });
      if (!ok) {
        return;
      }
    }
    try {
      const nextOutline = deleteOutlineItem(outlineData.outline, itemId);
      if (!nextOutline.length) {
        showToast('至少保留一个目录项', 'info');
        return;
      }
      await saveOutlineChange(nextOutline, 'delete', removedIds);
      setSelectedItemId(null);
      showToast('目录项已删除', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除目录项失败', 'error');
    }
  };

  const toggleExpanded = (itemId: string) => {
    setExpandedItems((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) {
        next.delete(itemId);
      } else {
        next.add(itemId);
      }
      return next;
    });
  };

  const expandAllItems = () => {
    if (activeOutlineData?.outline?.length) {
      setExpandedItems(collectOutlineIds(activeOutlineData.outline));
    }
  };

  const collapseAllItems = () => {
    setExpandedItems(new Set());
  };

  const startSorting = () => {
    if (!outlineData?.outline?.length) {
      return;
    }
    const lockMessage = getMutationLockMessage();
    if (lockMessage) {
      showToast(lockMessage, 'info');
      return;
    }

    setDraftOutlineData(outlineData);
    sortIdMapRef.current = createIdentityIdMap(outlineData.outline);
    setSorting(true);
    setSortDirty(false);
    setEditingItemId(null);
    setDraggingItemId(null);
    setDropTarget(null);
    showToast('仅支持同级目录排序；拖动只在前端调整，点击保存排序后才会写入数据库。', 'info');
  };

  const discardSorting = () => {
    setSorting(false);
    setDraftOutlineData(null);
    setSortDirty(false);
    setSavingSort(false);
    setDraggingItemId(null);
    setDropTarget(null);
    sortIdMapRef.current = {};
  };

  const saveSorting = async () => {
    if (!draftOutlineData?.outline?.length) {
      discardSorting();
      return;
    }
    if (!sortDirty) {
      discardSorting();
      return;
    }
    const lockMessage = getMutationLockMessage();
    if (lockMessage) {
      throw new Error(lockMessage);
    }

    setSavingSort(true);
    try {
      await onOutlineSaved({
        outlineData: draftOutlineData,
        reason: 'sort',
        idMap: sortIdMapRef.current,
      });
      discardSorting();
      showToast('目录排序已保存', 'success');
    } finally {
      setSavingSort(false);
    }
  };

  useEffect(() => {
    if (!onSortGuardChange) return;
    onSortGuardChange({
      hasUnsavedSort: () => sorting && sortDirty,
      saveSort: saveSorting,
      discardSort: discardSorting,
    });
    return () => onSortGuardChange(null);
  }, [onSortGuardChange, sorting, sortDirty, draftOutlineData]);

  const getDropPosition = (event: DragEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  };

  const canDropOnTarget = (draggedId: string, targetId: string) => {
    if (!activeOutlineData?.outline?.length || draggedId === targetId) return false;
    const dragged = findOutlineLocation(activeOutlineData.outline, draggedId);
    const target = findOutlineLocation(activeOutlineData.outline, targetId);
    return Boolean(dragged && target && dragged.parentId === target.parentId && dragged.level === target.level);
  };

  const handleDragStart = (event: DragEvent<HTMLDivElement>, item: OutlineItem) => {
    if (!sorting) {
      return;
    }
    setDraggingItemId(item.id);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', item.id);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>, item: OutlineItem) => {
    if (!sorting || !draggingItemId) {
      return;
    }
    event.preventDefault();
    const valid = canDropOnTarget(draggingItemId, item.id);
    event.dataTransfer.dropEffect = valid ? 'move' : 'none';
    setDropTarget({ itemId: item.id, position: getDropPosition(event), valid });
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>, item: OutlineItem) => {
    event.preventDefault();
    if (!sorting || !draftOutlineData?.outline?.length || !draggingItemId) {
      return;
    }

    const valid = canDropOnTarget(draggingItemId, item.id);
    if (!valid) {
      setDraggingItemId(null);
      setDropTarget(null);
      showToast('只能同级目录排序', 'info');
      return;
    }

    const sourceLocation = findOutlineLocation(draftOutlineData.outline, draggingItemId);
    if (!sourceLocation) {
      setDraggingItemId(null);
      setDropTarget(null);
      return;
    }

    const position = dropTarget?.itemId === item.id ? dropTarget.position : getDropPosition(event);
    const reordered = reorderOutlineSiblings(draftOutlineData.outline, sourceLocation.parentId, draggingItemId, item.id, position);
    const renumbered = renumberOutlineItemsWithIdMap(reordered);
    sortIdMapRef.current = composeIdMap(sortIdMapRef.current, renumbered.idMap);
    setDraftOutlineData({ ...draftOutlineData, outline: renumbered.outline });
    setExpandedItems((prev) => new Set([...prev].map((id) => renumbered.idMap[id] || id)));
    setSelectedItemId((prev) => (prev ? renumbered.idMap[prev] || prev : prev));
    setSortDirty(true);
    setDraggingItemId(null);
    setDropTarget(null);
  };

  const handleDragEnd = () => {
    setDraggingItemId(null);
    setDropTarget(null);
  };

  const renderItem = (item: OutlineItem, level = 0) => {
    if (!isVisibleOutlineItem(item)) return null;
    const visibleChildren = visibleOutlineItems(item.children);
    const hasChildren = visibleChildren.length > 0;
    const isExpanded = expandedItems.has(item.id);
    const isActive = selectedItemId === item.id;
    const nodeCoverageItems = coverageByNodeId.get(item.id) || [];
    const isCoverageHighlighted = isCoverageItemMatchedToNode(activeCoverageItem, item.id);
    const isDragging = draggingItemId === item.id;
    const isDropTarget = dropTarget?.itemId === item.id;
    const dropClass = isDropTarget
      ? dropTarget.valid
        ? ` is-drop-${dropTarget.position}`
        : ' is-drop-invalid'
      : '';

    return (
      <div className="outline-tree-node" key={item.id} style={{ '--outline-level': level } as CSSProperties}>
        <div
          className={`outline-tree-item${isActive ? ' is-active' : ''}${isCoverageHighlighted ? ' is-coverage-highlighted' : ''}${sorting ? ' is-sorting' : ''}${isDragging ? ' is-dragging' : ''}${dropClass}`}
          draggable={sorting}
          onDragStart={(event) => handleDragStart(event, item)}
          onDragOver={(event) => handleDragOver(event, item)}
          onDrop={(event) => handleDrop(event, item)}
          onDragEnd={handleDragEnd}
        >
          {sorting && <span className="outline-tree-drag-handle" aria-hidden="true">⋮⋮</span>}
          <button
            type="button"
            className={`outline-tree-toggle${hasChildren ? '' : ' is-leaf'}${isExpanded ? ' is-expanded' : ''}`}
            onClick={() => hasChildren && toggleExpanded(item.id)}
            disabled={!hasChildren}
            aria-label={hasChildren ? `${isExpanded ? '折叠' : '展开'} ${item.title}` : `${item.title} 无子目录`}
          >
            {hasChildren ? '›' : '•'}
          </button>
          <button
            type="button"
            className="outline-tree-content"
            onClick={() => setSelectedItemId(item.id)}
            onDoubleClick={() => hasChildren && toggleExpanded(item.id)}
          >
            <strong>{sourceHeadingTitle(item) ?? formatOutlineTitle(displayIds.get(item.id) || item.id, item.title, exportFormat.headings[Math.min(level, 5)])}</strong>
            {sectionTypeLabel(inferSectionType(item)) ? <em className="outline-tree-section-type">{sectionTypeLabel(inferSectionType(item))}</em> : null}
            {nodeCoverageItems.length > 0 && (
              <span className="outline-tree-coverage-badges" aria-label="响应方案覆盖要求">
                {nodeCoverageItems.slice(0, 2).map((coverageItem) => (
                  <span
                    className={`outline-tree-coverage-badge ${getCoverageStatusClass(coverageItem.status)}`}
                    key={`${item.id}-${coverageItem.index}`}
                    title={`${getCoverageStatusLabel(coverageItem.status)}：${coverageItem.requirement}`}
                  >
                    响应{coverageItem.index}{coverageItem.status === 'repaired' ? '·修复' : ''}
                  </span>
                ))}
                {nodeCoverageItems.length > 2 && <span className="outline-tree-coverage-badge is-more">+{nodeCoverageItems.length - 2}</span>}
              </span>
            )}
          </button>
        </div>
        {hasChildren && isExpanded && visibleChildren.map((child) => renderItem(child, level + 1))}
      </div>
    );
  };

  return (
    <div className="plan-step-body outline-generation-page">
      <section className="outline-command-bar">
        <div>
          <span className="section-kicker">STEP 03</span>
          <strong>目录生成</strong>
          <p>{isExpansionWorkflow ? `当前原方案目录使用方式：${outlineExpansionModeLabels[outlineExpansionMode]}。` : '目录仅依据本次招标文件生成；参考知识库可在正文生成配置中选择。'}</p>
        </div>
        <div className="outline-command-actions">
          <WorkflowRefreshButton onClick={onRefresh} />
          <button type="button" className="primary-action" onClick={startOutlineGenerationFromToolbar} disabled={generating || sorting || contentMutationLocked || !projectOverview || !techRequirements}>
            {generating
              ? (isExpansionWorkflow ? 'AI 正在补充原方案目录' : '正在锁定格式目录')
              : outlineData
                ? (isExpansionWorkflow ? '重新补充原方案目录' : '重新读取格式目录')
                : '读取格式目录'}
          </button>
        </div>
      </section>

      <section className="outline-generation-workspace">
        <aside className="outline-progress-panel">
          <div className="analysis-result-head">
            <strong>生成过程</strong>
            <span>{statusText}</span>
          </div>
          <div className={`content-outline-stats outline-progress-summary${progressCollapsed ? ' is-collapsed' : ''}`}>
            <button type="button" onClick={() => setProgressCollapsed((prev) => !prev)} aria-expanded={!progressCollapsed}>
              <span>生成进度</span>
              <strong>{progress}%</strong>
              <em>{progressCollapsed ? '展开' : '折叠'}</em>
            </button>
            {!progressCollapsed && (
              <div className="content-outline-stats-body">
                <div className="content-generation-progress-track" aria-label={`目录生成进度 ${progress}%`}>
                  <span style={{ width: `${progress}%` }} />
                </div>
                <p>{statusMessage}</p>
                {(elapsedText || staleText) && (
                  <div className="outline-progress-meta">
                    {elapsedText && <span>{elapsedText}</span>}
                    {staleText && <span>{staleText}</span>}
                  </div>
                )}
                {taskFailed && <small>{task?.error || latestLog || '目录生成失败'}</small>}
              </div>
            )}
          </div>
          {proposalCoverage && (
            <section className="outline-coverage-summary-card">
              <div className="outline-coverage-summary-head">
                <span>响应方案覆盖矩阵</span>
                <strong>{proposalCoverage.covered_total}/{proposalCoverage.total} 覆盖</strong>
              </div>
              <p>来源：{proposalCoverage.source_title || '技术/响应方案章节要求'}</p>
              <div className="outline-coverage-summary-counts" aria-label="响应方案章节要求覆盖统计">
                <span className="outline-coverage-status-pill is-covered">已覆盖 {proposalCoverage.covered}</span>
                <span className="outline-coverage-status-pill is-repaired">已修复 {proposalCoverage.repaired}</span>
                {proposalCoverage.partial > 0 && <span className="outline-coverage-status-pill is-partial">待复核 {proposalCoverage.partial}</span>}
                <span className="outline-coverage-status-pill is-missing">缺失 {proposalCoverage.missing}</span>
              </div>
              <button type="button" onClick={() => setCoverageDialogOpen(true)}>
                查看覆盖明细
              </button>
            </section>
          )}
          <div className="outline-progress-log" ref={logListRef}>
            {progressLogs.length ? progressLogs.map((item, index) => (
              <p className={index === progressLogs.length - 1 ? 'is-latest' : ''} key={`${item}-${index}`}>{item}</p>
            )) : <p>等待生成任务启动。</p>}
          </div>
        </aside>

        <section className="outline-tree-panel">
          <div className="analysis-result-head outline-tree-head">
            <div>
              <strong>目录结构</strong>
              <span>{visibleOutlineItems(activeOutlineData?.outline).length} 个一级目录{sorting ? ' · 排序中' : ''}</span>
            </div>
            <div className="outline-tree-tools">
              {sorting ? (
                <>
                  <button type="button" className="outline-save-sort-action" onClick={() => { void saveSorting().catch((error) => showToast(error instanceof Error ? error.message : '保存排序失败', 'error')); }} disabled={savingSort}>
                    {savingSort ? '正在保存...' : '保存排序'}
                  </button>
                  <button type="button" onClick={expandAllItems} disabled={!activeOutlineData?.outline?.length}>全部展开</button>
                  <button type="button" onClick={collapseAllItems} disabled={!activeOutlineData?.outline?.length}>全部折叠</button>
                </>
              ) : (
                <>
                {outlineData && (
                <button type="button" className="outline-add-root-action" onClick={() => { void addRootItem(); }} disabled={outlineMutationLocked}>
                  添加一级目录
                </button>
                )}
                {outlineData && (
                  <button type="button" onClick={startSorting} disabled={outlineMutationLocked || !outlineData?.outline?.length}>目录排序</button>
                )}
                <button type="button" onClick={expandAllItems} disabled={!activeOutlineData?.outline?.length}>全部展开</button>
                <button type="button" onClick={collapseAllItems} disabled={!activeOutlineData?.outline?.length}>全部折叠</button>
                </>
              )}
            </div>
          </div>
          {activeOutlineData?.outline?.length ? (
            <div className={`outline-tree-list${sorting ? ' is-sorting' : ''}`}>
              {visibleOutlineItems(activeOutlineData.outline).map((item) => renderItem(item))}
            </div>
          ) : (
            <div className="markdown-empty-state outline-empty-state">
              <strong>尚未生成目录</strong>
              <p>先完成招标文件解析，再生成技术方案目录。</p>
            </div>
          )}
        </section>

        <aside className="outline-detail-panel">
          <div className="analysis-result-head">
            <div>
              <strong>目录项详情</strong>
              <span>{selectedItem ? selectedItem.id : '未选择'}</span>
            </div>
          </div>
          {selectedItem ? (
            <div className="outline-detail-body">
              {(generating || contentMutationLocked || sorting) && (
                <div className="outline-detail-lock">
                  {sorting
                    ? '目录排序中，当前目录暂不可编辑。'
                    : contentMutationLocked
                      ? '正文生成任务正在运行或暂停中，当前目录暂不可编辑。'
                      : '目录生成任务正在运行，当前目录暂不可编辑，避免覆盖后台生成结果。'}
                </div>
              )}
              {editingItemId === selectedItem.id ? (
                <>
                  <label>
                    <span>标题</span>
                    <input value={editTitle} onChange={(event) => setEditTitle(event.target.value)} disabled={outlineMutationLocked || sorting} />
                  </label>
                  <label>
                    <span>描述</span>
                    <textarea value={editDescription} onChange={(event) => setEditDescription(event.target.value)} disabled={outlineMutationLocked || sorting} />
                  </label>
                  <div className="outline-detail-actions">
                    <button type="button" className="primary-action" onClick={() => { void saveEditing(); }} disabled={outlineMutationLocked || sorting}>保存</button>
                    <button type="button" className="secondary-action" onClick={() => setEditingItemId(null)}>取消</button>
                  </div>
                </>
              ) : (
                <>
                  <h3>{selectedItem.title}</h3>
                  <p>{selectedItem.description || '无描述'}</p>
                  {selectedItem.isMirror && (
                    <div className="outline-content-mode-badge">
                      <span>镜像搬运</span>
                      <small>跳过正文 LLM，逐字搬运招标采购需求原文。</small>
                    </div>
                  )}
                  {selectedItem.source_requirement_title && <small>来源评分项：{selectedItem.source_requirement_title}</small>}
                  {selectedCoverageItems.length > 0 && (
                    <div className="outline-detail-coverage-card">
                      <strong>响应方案覆盖</strong>
                      {selectedCoverageItems.map((coverageItem) => (
                        <button
                          type="button"
                          key={coverageItem.index}
                          className={`outline-detail-coverage-row ${getCoverageStatusClass(coverageItem.status)}`}
                          onClick={() => {
                            focusCoverageItem(coverageItem);
                            setCoverageDialogOpen(true);
                          }}
                        >
                          <span>{getCoverageStatusLabel(coverageItem.status)}</span>
                          <em>#{coverageItem.index}</em>
                          <p>{coverageItem.requirement}</p>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="outline-detail-actions">
                    <button type="button" className="primary-action" onClick={() => startEditing(selectedItem)} disabled={outlineMutationLocked || sorting}>编辑</button>
                    <button type="button" className="secondary-action" onClick={() => { void addChildItem(selectedItem.id); }} disabled={outlineMutationLocked || sorting}>添加子目录</button>
                    <button type="button" className="danger-action" onClick={() => { void removeItem(selectedItem.id); }} disabled={outlineMutationLocked || sorting}>删除</button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="markdown-empty-state outline-empty-state">
              <strong>选择一个目录项</strong>
              <p>在左侧目录树中选择章节后，可查看并编辑标题和描述。</p>
            </div>
          )}
        </aside>
      </section>

      <Dialog.Root open={coverageDialogOpen} onOpenChange={setCoverageDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="content-regenerate-modal" />
          <Dialog.Content className="outline-coverage-dialog">
            <div className="outline-coverage-dialog-titlebar">
              <div>
                <Dialog.Title>响应方案章节要求覆盖矩阵</Dialog.Title>
                <Dialog.Description>
                  用于解释 STEP03 最终目录如何覆盖招标文件中的「{proposalCoverage?.source_title || '技术/响应方案'}」章节要求。
                </Dialog.Description>
              </div>
              {proposalCoverage && (
                <div className="outline-coverage-dialog-stats" aria-label="覆盖矩阵统计">
                  <span className="outline-coverage-status-pill is-covered">已覆盖 {proposalCoverage.covered}</span>
                  <span className="outline-coverage-status-pill is-repaired">已修复 {proposalCoverage.repaired}</span>
                  {proposalCoverage.partial > 0 && <span className="outline-coverage-status-pill is-partial">待复核 {proposalCoverage.partial}</span>}
                  <span className="outline-coverage-status-pill is-missing">缺失 {proposalCoverage.missing}</span>
                </div>
              )}
            </div>

            {proposalCoverage ? (
              <>
                <div className="outline-coverage-source-card">
                  <span>来源章节：{proposalCoverage.source_title || '技术/响应方案章节要求'}</span>
                  <p>系统优先按技术评分表生成主目录，再用响应方案章节要求做覆盖审查；缺失项会在最终审核阶段补齐，并在此标记为“已修复”。</p>
                </div>
                <div className="outline-coverage-table-wrap">
                  <table className="outline-coverage-table">
                    <thead>
                      <tr>
                        <th>序号</th>
                        <th>招标文件要求</th>
                        <th>覆盖状态</th>
                        <th>匹配目录节点</th>
                        <th>判断依据</th>
                      </tr>
                    </thead>
                    <tbody>
                      {proposalCoverage.items.map((coverageItem) => {
                        const primaryMatch = coverageItem.matches?.[0];
                        const isActiveCoverage = activeCoverageIndex === coverageItem.index;
                        return (
                          <tr
                            className={isActiveCoverage ? 'is-active' : ''}
                            key={coverageItem.index}
                            tabIndex={0}
                            onClick={() => focusCoverageItem(coverageItem)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                focusCoverageItem(coverageItem);
                              }
                            }}
                          >
                            <td>{coverageItem.index}</td>
                            <td>{coverageItem.requirement}</td>
                            <td>
                              <span className={`outline-coverage-status-pill ${getCoverageStatusClass(coverageItem.status)}`}>
                                {getCoverageStatusLabel(coverageItem.status)}
                              </span>
                            </td>
                            <td>
                              {primaryMatch ? (
                                <span className="outline-coverage-node-path">{primaryMatch.node_path || primaryMatch.node_title}</span>
                              ) : (
                                <span className="outline-coverage-node-empty">未匹配</span>
                              )}
                            </td>
                            <td>{coverageItem.evidence}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="outline-coverage-dialog-footer">
                  <p>点击任一行，会在中间目录树高亮对应节点，并在右侧展示覆盖依据。</p>
                  <div>
                    <button type="button" className="secondary-action" onClick={exportCoverageDetail}>导出明细</button>
                    <Dialog.Close asChild>
                      <button type="button" className="primary-action">关闭</button>
                    </Dialog.Close>
                  </div>
                </div>
              </>
            ) : (
              <div className="markdown-empty-state outline-empty-state">
                <strong>暂无覆盖矩阵</strong>
                <p>仅当招标文件中识别到明确的技术/响应方案章节要求后，目录生成完成才会产生覆盖矩阵。</p>
              </div>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {outlineConfirmDialog}
    </div>
  );
}

export default OutlineEditPage;
