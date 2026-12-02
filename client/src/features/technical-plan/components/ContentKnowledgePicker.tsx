import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useMemo, useState } from 'react';
import { knowledgeBaseApi, type KnowledgeBaseIndex, type KnowledgeDocumentDto } from '../../../shared/api/knowledge-base';
import { isCompanyKnowledgeFolder } from '../../knowledge-base/folderKind';

const emptyIndex: KnowledgeBaseIndex = { folders: [], documents: [] };

interface ContentKnowledgePickerProps {
  open: boolean;
  selectedIds: string[];
  selectedItemIds?: string[];
  disabled?: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (documentIds: string[], itemIds: string[]) => Promise<void> | void;
}

export default function ContentKnowledgePicker({ open, selectedIds, selectedItemIds = [], disabled = false, onOpenChange, onSave }: ContentKnowledgePickerProps) {
  const [index, setIndex] = useState<KnowledgeBaseIndex>(emptyIndex);
  const [draftIds, setDraftIds] = useState<string[]>(selectedIds);
  const [draftItemIds, setDraftItemIds] = useState<string[]>(selectedItemIds);
  const [itemsByDocument, setItemsByDocument] = useState<Record<string, Array<{ id: string; title: string }>>>({});
  const [expandedDocumentId, setExpandedDocumentId] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraftIds(selectedIds);
    setDraftItemIds(selectedItemIds);
    setItemsByDocument({});
    setExpandedDocumentId(null);
    setKeyword('');
    let mounted = true;
    setLoading(true);
    knowledgeBaseApi.list()
      .then((data) => {
        if (!mounted) return;
        const next = data || emptyIndex;
        const companyFolderIds = new Set(next.folders.filter(isCompanyKnowledgeFolder).map((folder) => folder.id));
        const allowedDocumentIds = new Set(next.documents.filter((document) => companyFolderIds.has(document.folder_id)).map((document) => document.id));
        setIndex(next);
        setDraftIds(selectedIds.filter((id) => allowedDocumentIds.has(id)));
        setDraftItemIds(selectedItemIds.filter((id) => allowedDocumentIds.has(id.split('::')[0] || id)));
      })
      .catch(() => { if (mounted) setIndex(emptyIndex); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [open, selectedIds, selectedItemIds]);

  const companyFolders = useMemo(
    () => index.folders.filter(isCompanyKnowledgeFolder),
    [index.folders],
  );
  const companyFolderIds = useMemo(() => new Set(companyFolders.map((folder) => folder.id)), [companyFolders]);
  const availableDocuments = useMemo(
    () => index.documents.filter((document) => document.status === 'success' && companyFolderIds.has(document.folder_id)),
    [companyFolderIds, index.documents],
  );
  const visibleGroups = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return companyFolders.flatMap((folder) => {
      const documents = availableDocuments.filter((document) => document.folder_id === folder.id)
        .filter((document) => !query || folder.name.toLowerCase().includes(query) || document.file_name.toLowerCase().includes(query));
      return documents.length ? [{ folder, documents }] : [];
    });
  }, [availableDocuments, companyFolders, keyword]);
  const selectedDocuments = draftIds
    .map((id) => availableDocuments.find((document) => document.id === id))
    .filter((document): document is KnowledgeDocumentDto => Boolean(document));

  const toggleDocument = (document: KnowledgeDocumentDto) => {
    setDraftIds((current) => current.includes(document.id)
      ? current.filter((id) => id !== document.id)
      : [...current, document.id]);
    if (draftIds.includes(document.id)) {
      setDraftItemIds((current) => current.filter((id) => !id.startsWith(`${document.id}::`)));
    }
  };

  const selectFolder = (documents: KnowledgeDocumentDto[]) => {
    setDraftIds((current) => [...new Set([...current, ...documents.map((document) => document.id)])]);
    setDraftItemIds((current) => current.filter((id) => !documents.some((document) => id.startsWith(`${document.id}::`))));
  };

  const clearFolder = (documents: KnowledgeDocumentDto[]) => {
    const ids = new Set(documents.map((document) => document.id));
    setDraftIds((current) => current.filter((id) => !ids.has(id)));
    setDraftItemIds((current) => current.filter((id) => !documents.some((document) => id.startsWith(`${document.id}::`))));
  };

  const toggleDocumentItems = async (document: KnowledgeDocumentDto) => {
    if (expandedDocumentId === document.id) {
      setExpandedDocumentId(null);
      return;
    }
    setExpandedDocumentId(document.id);
    if (itemsByDocument[document.id]) return;
    const rawItems = await knowledgeBaseApi.readItems(document.id);
    const items = rawItems.map((item: any) => ({ id: String(item.id || item.item_id || ''), title: String(item.title || item.label || item.content || '未命名条目') })).filter((item) => item.id);
    setItemsByDocument((current) => ({ ...current, [document.id]: items }));
  };

  const toggleItem = (document: KnowledgeDocumentDto, itemId: string) => {
    if (!draftIds.includes(document.id)) setDraftIds((current) => [...current, document.id]);
    const prefix = `${document.id}::`;
    const current = draftItemIds.filter((id) => id.startsWith(prefix));
    const all = (itemsByDocument[document.id] || []).map((item) => `${prefix}${item.id}`);
    const selected = current.includes(`${prefix}${itemId}`);
    const next = selected ? current.filter((id) => id !== `${prefix}${itemId}`) : [...current, `${prefix}${itemId}`];
    setDraftItemIds((ids) => [...ids.filter((id) => !id.startsWith(prefix)), ...(selected || current.length ? next : all.filter((id) => id !== `${prefix}${itemId}`))]);
  };

  const save = async () => {
    setSaving(true);
    try {
      const allowed = new Set(availableDocuments.map((document) => document.id));
      await onSave(draftIds.filter((id) => allowed.has(id)), draftItemIds.filter((id) => allowed.has(id.split('::')[0] || id)));
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => { if (!saving) onOpenChange(nextOpen); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="content-knowledge-picker-overlay" />
        <Dialog.Content className="content-knowledge-picker-dialog" aria-describedby={undefined}>
          <div className="content-regenerate-card-head">
            <Dialog.Title>参考知识库</Dialog.Title>
            <Dialog.Description>选择用于辅助正文生成的企业资料。招标文件要求仍以本次招标文件为准。</Dialog.Description>
          </div>
          <div className="content-knowledge-picker-summary">已选择 {selectedDocuments.length} 个文档</div>
          <div className="content-knowledge-picker-search">
            <input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索文件夹或文档" />
            <span>共 {availableDocuments.length} 个可用文档</span>
          </div>
          <div className="content-knowledge-picker-body">
            <section className="content-knowledge-picker-browser">
              {loading ? <div className="content-knowledge-picker-empty">正在读取知识库...</div> : null}
              {!loading && !availableDocuments.length ? <div className="content-knowledge-picker-empty">暂无已完成的知识库文档</div> : null}
              {!loading && visibleGroups.map(({ folder, documents }) => {
                const selectedCount = documents.filter((document) => draftIds.includes(document.id)).length;
                return (
                  <section className="content-knowledge-picker-folder" key={folder.id}>
                    <div className="content-knowledge-picker-folder-head">
                      <strong>{folder.name}</strong>
                      <span>{documents.length} 个 / 已选 {selectedCount}</span>
                      <button type="button" onClick={() => selectFolder(documents)} disabled={disabled || saving}>全选</button>
                      <button type="button" onClick={() => clearFolder(documents)} disabled={disabled || saving || !selectedCount}>取消</button>
                    </div>
                    {documents.map((document) => (
                      <div key={document.id}>
                        <div className={`content-knowledge-picker-document${draftIds.includes(document.id) ? ' is-selected' : ''}`}>
                          <label>
                            <input type="checkbox" checked={draftIds.includes(document.id)} onChange={() => toggleDocument(document)} disabled={disabled || saving} />
                            <strong>{document.file_name}</strong>
                          </label>
                          <small>{document.item_count} 条</small>
                          <button type="button" className="content-knowledge-picker-items-button" onClick={() => void toggleDocumentItems(document)} disabled={disabled || saving}>{expandedDocumentId === document.id ? '收起' : '选条目'}</button>
                        </div>
                        {expandedDocumentId === document.id && (
                          <div className="content-knowledge-picker-items">
                            {(itemsByDocument[document.id] || []).map((item) => {
                              const itemKey = `${document.id}::${item.id}`;
                              const partial = draftItemIds.filter((id) => id.startsWith(`${document.id}::`));
                              const checked = draftIds.includes(document.id) && (!partial.length || partial.includes(itemKey));
                              return <label key={itemKey}><input type="checkbox" checked={checked} onChange={() => toggleItem(document, item.id)} disabled={disabled || saving} /><span>{item.title}</span></label>;
                            })}
                          </div>
                        )}
                      </div>
                    ))}
                  </section>
                );
              })}
            </section>
            <aside className="content-knowledge-picker-selected">
              <strong>本次已选</strong>
              {selectedDocuments.length ? selectedDocuments.map((document) => (
                <div key={document.id}>
                  <span title={document.file_name}>{document.file_name}</span>
                  <button type="button" onClick={() => toggleDocument(document)} disabled={disabled || saving}>移除</button>
                </div>
              )) : <span className="content-knowledge-picker-empty">未选择知识库文档</span>}
            </aside>
          </div>
          <div className="content-regenerate-actions">
            <button
              className="secondary-action"
              type="button"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >取消</button>
            <button type="button" className="primary-action" onClick={() => void save()} disabled={disabled || saving}>{saving ? '保存中...' : '保存配置'}</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
