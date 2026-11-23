import { navigationIcons } from '../../../components/Sidebar';
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchProjectStats, deleteProject, updateProject, type Project } from '../../../shared/api/projects';
import { useProject } from '../../../app/ProjectContext';
import { useAuth } from '../../../shared/api/auth';
import { useToast } from '../../../shared/ui';
import BlockCreateProjectDialog from '../../../components/BlockCreateProjectDialog';
import CreateProjectModal from '../../../components/CreateProjectModal';
import AssetExpiryWidget from '../components/AssetExpiryWidget';
import type { SectionId } from '../../../shared/types/navigation';

interface DashboardPageProps {
  onSectionChange: (section: SectionId) => void;
}

const STATUS_META: Record<string, { label: string; color: string }> = {
  draft: { label: '草稿', color: '#98a2b3' },
  active: { label: '进行中', color: '#2174fd' },
  submitted: { label: '已提交', color: '#5b54d3' },
  completed: { label: '已完成', color: '#168a4a' },
};

/** 左侧四个主入口，覆盖标书生产主链路；其余模块走侧边导航 */
const HOME_ENTRIES: Array<{ section: SectionId; label: string; hint: string; tone: string }> = [
  { section: 'technical-plan', label: '生成技术方案', hint: '根据招标文件重头编写标书', tone: 'start' },
  { section: 'existing-plan-expansion', label: '已有方案扩写', hint: '上传已写方案，优化扩充', tone: 'expand' },
  { section: 'duplicate-check', label: '标书查重', hint: '相似度与重复表达检测', tone: 'check' },
  { section: 'rejection-check', label: '废标项检查', hint: '硬性条款与响应完整性', tone: 'risk' },
];

function formatDate(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function DashboardPage({ onSectionChange }: DashboardPageProps) {
  const { projects, activeProject, switchTo, createAndSwitch } = useProject();
  const { user } = useAuth();
  const { showToast } = useToast();
  const qc = useQueryClient();
  const { data: stats } = useQuery({ queryKey: ['projects', 'stats'], queryFn: fetchProjectStats });

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [entryError, setEntryError] = useState('');
  const [shaking, setShaking] = useState(false);
  const [blockProject, setBlockProject] = useState<Project | null>(null);
  const [blockBusy, setBlockBusy] = useState(false);

  const now = new Date();
  const dateTitle = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' }).format(now);
  const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'long' }).format(now);

  const filtered = useMemo(() => {
    const kw = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (!kw) return true;
      return p.name.toLowerCase().includes(kw) || p.projectCode.toLowerCase().includes(kw);
    });
  }, [projects, search, statusFilter]);

  const runningCount = projects.filter((p) => p.status === 'active').length;
  const hasProject = Boolean(activeProject);

  useEffect(() => {
    if (hasProject) setEntryError('');
  }, [hasProject]);

  // 没有项目时不允许进入业务页，直接给出醒目提示
  const enterSection = (section: SectionId) => {
    if (!activeProject) {
      setEntryError(projects.length ? '请先在顶栏选择要处理的项目' : '还没有项目，请先新建一个项目再进入');
      setShaking(true);
      window.setTimeout(() => setShaking(false), 360);
      return;
    }
    onSectionChange(section);
  };

  const handleOpen = async (p: Project) => {
    try {
      await switchTo(p.id);
      onSectionChange(p.isComplete ? 'project-summary' : 'technical-plan');
    } catch (err) {
      showToast(`切换失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleDelete = async (p: Project) => {
    if (!window.confirm(`确认删除项目「${p.name}」？其工作区数据将被清空，此操作不可撤销。`)) return;
    try {
      await deleteProject(p.id);
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['projects', 'stats'] });
      showToast('项目已删除', 'success');
    } catch (err) {
      showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const firstIncomplete = (): Project | null => {
    const pending = projects
      .filter((p) => p.isComplete === false)
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    return pending[0] ?? null;
  };

  const openCreate = () => {
    if (user?.role !== 'admin') {
      const incomplete = firstIncomplete();
      if (incomplete) {
        setBlockProject(incomplete);
        return;
      }
    }
    setCreateOpen(true);
  };

  const handleCreate = async (name: string, description: string) => {
    await createAndSwitch(name, description);
    await qc.invalidateQueries({ queryKey: ['projects'] });
    await qc.invalidateQueries({ queryKey: ['projects', 'stats'] });
    setCreateOpen(false);
    showToast('项目已创建', 'success');
    onSectionChange('technical-plan');
  };

  const handleBlockContinue = async () => {
    if (!blockProject) return;
    try {
      await switchTo(blockProject.id);
      setBlockProject(null);
      onSectionChange('technical-plan');
    } catch (err) {
      showToast(`切换失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleBlockDelete = async () => {
    if (!blockProject) return;
    setBlockBusy(true);
    try {
      await deleteProject(blockProject.id);
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['projects', 'stats'] });
      setBlockProject(null);
      showToast('已删除未完成项目，可继续新建', 'success');
      setCreateOpen(true);
    } catch (err) {
      showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBlockBusy(false);
    }
  };

  const startRename = (p: Project) => {
    setEditingId(p.id);
    setEditingName(p.name);
  };

  const cancelRename = () => {
    setEditingId(null);
    setEditingName('');
  };

  const commitRename = async (p: Project) => {
    const trimmed = editingName.trim();
    if (!trimmed) {
      showToast('项目名称不能为空', 'error');
      setEditingId(null);
      setEditingName('');
      return;
    }
    if (trimmed === p.name) {
      setEditingId(null);
      setEditingName('');
      return;
    }
    try {
      await updateProject(p.id, { name: trimmed });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['projects', 'stats'] });
      showToast('项目名称已更新', 'success');
    } catch (err) {
      showToast(`重命名失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setEditingId(null);
      setEditingName('');
    }
  };

  return (
    <div className="home-entry-page">
      <div className="home-entry-columns">
        {/* 左：主入口 */}
        <section className="home-entry-actions" aria-label="业务入口">
          {entryError && (
            <div className="home-entry-alert" role="alert">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 9v4M12 17h.01" />
                <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
              </svg>
              <span>{entryError}</span>
              <button type="button" onClick={() => { setEntryError(''); openCreate(); }}>新建项目</button>
              <button type="button" className="home-entry-alert-close" onClick={() => setEntryError('')} aria-label="关闭提示">×</button>
            </div>
          )}
          <div className={`home-entry-grid${shaking ? ' is-shaking' : ''}`}>
            {HOME_ENTRIES.map((entry) => {
              const Icon = navigationIcons[entry.section];
              return (
                <button
                  key={entry.section}
                  type="button"
                  className={`home-entry-action ${entry.tone}`}
                  onClick={() => enterSection(entry.section)}
                >
                  <span aria-hidden="true">{Icon ? <Icon /> : null}</span>
                  <strong>{entry.label}</strong>
                  <small>{entry.hint}</small>
                </button>
              );
            })}
          </div>

          <div className="home-entry-status">
            <span>
              <i aria-hidden="true" />
              {stats ? `本月新增 ${stats.thisMonth} 个项目` : '正在统计项目数据'}
            </span>
            <span>
              共 {projects.length} 个项目 · 进行中 {runningCount}
            </span>
          </div>
        </section>

        {/* 右：项目信息 */}
        <section className="home-today-pane">
          <header className="home-today-header">
            <div>
              <h2>{dateTitle}</h2>
              <p>{weekday}</p>
            </div>
            <div className="home-today-metrics">
              <span>
                <em>{stats?.total ?? projects.length}</em>项目
              </span>
              <span>
                <em>{stats?.runningTasks ?? 0}</em>进行中任务
              </span>
              <span>
                <em>{stats?.completionRate ?? 0}%</em>完成率
              </span>
            </div>
          </header>

          <AssetExpiryWidget onSectionChange={onSectionChange} />

          {activeProject ? (
            <article
              className="home-current"
              tabIndex={0}
              role="button"
              onClick={() => void handleOpen(activeProject)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  void handleOpen(activeProject);
                }
              }}
            >
              <div className="home-current-top">
                <span className="home-current-label">
                  <i aria-hidden="true" />
                  当前项目
                </span>
                <span
                  className="home-pill"
                  style={{
                    color: (STATUS_META[activeProject.status] ?? STATUS_META.draft).color,
                    background: `${(STATUS_META[activeProject.status] ?? STATUS_META.draft).color}1f`,
                  }}
                >
                  {(STATUS_META[activeProject.status] ?? STATUS_META.draft).label}
                </span>
              </div>
              <h3>{activeProject.name}</h3>
              <p>
                {activeProject.projectCode} · 更新于 {formatDate(activeProject.updatedAt)}
              </p>
              <div className="home-current-progress">
                <span className="home-progress-track">
                  <span
                    className="home-progress-fill"
                    style={{ width: `${activeProject.progress ?? 0}%` }}
                  />
                </span>
                <span>{activeProject.progress ?? 0}%</span>
              </div>
              <button type="button">继续编写</button>
            </article>
          ) : (
            <div className="home-empty-current">
              <strong>尚未选择项目</strong>
              <p>用顶栏的项目菜单切换项目，或在右侧列表新建。</p>
            </div>
          )}

          <div className="home-project-list">
            <div className="home-project-head">
              <p className="home-project-title">
                项目列表<em>{filtered.length}</em>
              </p>
              <div className="home-project-tools">
                <input
                  type="search"
                  className="home-project-search"
                  placeholder="搜索编号或名称"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  aria-label="搜索项目"
                />
                <select
                  className="home-project-filter"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  aria-label="按状态筛选"
                >
                  <option value="all">全部</option>
                  <option value="draft">草稿</option>
                  <option value="active">进行中</option>
                  <option value="submitted">已提交</option>
                  <option value="completed">已完成</option>
                </select>
                <button type="button" className="home-project-create" onClick={openCreate}>
                  <span aria-hidden="true">+</span> 新建项目
                </button>
              </div>
            </div>

            <div className="home-project-scroll">
              {filtered.length === 0 ? (
                <p className="home-project-empty">
                  {projects.length === 0 ? '还没有项目，点右上角「新建项目」开始。' : '没有匹配的项目'}
                </p>
              ) : (
                filtered.map((p) => {
                  const meta = STATUS_META[p.status] ?? STATUS_META.draft;
                  return (
                    <div
                      key={p.id}
                      className={`home-project-row${activeProject?.id === p.id ? ' is-active' : ''}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => void handleOpen(p)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleOpen(p);
                        }
                      }}
                    >
                      <code className="home-project-code">{p.projectCode}</code>
                      <div className="home-project-main">
                        {editingId === p.id ? (
                          <input
                            type="text"
                            className="home-project-rename"
                            value={editingName}
                            autoFocus
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => setEditingName(e.target.value)}
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void commitRename(p);
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                cancelRename();
                              }
                            }}
                            onBlur={() => void commitRename(p)}
                          />
                        ) : (
                          <strong title="双击重命名" onDoubleClick={() => startRename(p)}>
                            {p.name}
                          </strong>
                        )}
                        <small>
                          {p.ownerName || '—'} · {formatDate(p.updatedAt)}
                        </small>
                      </div>
                      <span
                        className="home-pill"
                        style={{ color: meta.color, background: `${meta.color}1f` }}
                      >
                        {meta.label}
                      </span>
                      <div className="home-project-progress">
                        <span className="home-progress-track">
                          <span className="home-progress-fill" style={{ width: `${p.progress ?? 0}%` }} />
                        </span>
                        <em>{p.progress ?? 0}%</em>
                      </div>
                      <div className="home-project-actions">
                        <button
                          type="button"
                          className="home-row-action"
                          onClick={(e) => {
                            e.stopPropagation();
                            startRename(p);
                          }}
                        >
                          重命名
                        </button>
                        <button
                          type="button"
                          className="home-row-action is-danger"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDelete(p);
                          }}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </section>
      </div>

      <CreateProjectModal
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreate={handleCreate}
        onError={(msg) => showToast(msg, 'error')}
      />

      <BlockCreateProjectDialog
        open={!!blockProject}
        conflictingProject={blockProject}
        busy={blockBusy}
        onContinue={() => { void handleBlockContinue(); }}
        onDelete={() => { void handleBlockDelete(); }}
        onCancel={() => setBlockProject(null)}
      />
    </div>
  );
}

export default DashboardPage;
