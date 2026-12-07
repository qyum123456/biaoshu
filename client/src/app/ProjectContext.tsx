// 项目上下文：持当前活跃项目 id，注入到 http X-Project-Id 头 + SSE ?projectId= 查询。
// 登录后挂载（AppProviders 内）。boot 时按 config.activeProjectId 提示 → 否则首个项目 → 否则 null。
// 切换项目：POST /projects/:id/activate 持久化 → 更新模块变量 + SSE 重连 + invalidate 工作区查询。
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  activateProject,
  createProject,
  fetchProjects,
  type Project,
} from '../shared/api/projects';
import { setActiveProjectId } from '../shared/api/http';
import { sseManager } from '../shared/api/sse';
import { useConfig } from '../shared/api/config';
import { PROJECT_LIST_SSE_DEBOUNCE_MS, projectListRefetchIntervalMs } from './projectListRefresh';
import { mergeCreatedProjectIntoList } from './createProjectListCache';

interface ProjectContextValue {
  projects: Project[];
  activeProjectId: number | null;
  activeProject: Project | null;
  loading: boolean;
  resolved: boolean;
  switchTo: (id: number) => Promise<void>;
  createAndSwitch: (name: string, description?: string) => Promise<Project>;
  refresh: () => void;
}

const ProjectContext = createContext<ProjectContextValue | null>(null);

export function ProjectProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const { data: config } = useConfig();
  const { data: projects, isLoading: projectsLoading } = useQuery({
    queryKey: ['projects'],
    queryFn: fetchProjects,
    refetchInterval: (query) => projectListRefetchIntervalMs(query.state.data),
    refetchIntervalInBackground: false,
  });
  const list = projects ?? [];

  // undefined = 尚未完成首次解析；number = 已选定；null = 无项目。
  const [activeId, setActiveId] = useState<number | null | undefined>(undefined);
  const resolvedRef = useRef(false);

  // 首次解析：config 提示 → 首个项目 → null。仅跑一次。
  useEffect(() => {
    if (resolvedRef.current) return;
    if (projectsLoading) return; // 等列表就绪
    resolvedRef.current = true;
    const hint = config?.activeProjectId ?? null;
    const valid = hint != null && list.some((p) => p.id === hint);
    if (valid) {
      setActiveId(hint);
      return;
    }
    if (list.length > 0) {
      const target = list[0].id;
      // 提示缺失或失效：服务端落 activeProjectId，再切。
      void activateProject(target).catch(() => undefined);
      setActiveId(target);
      return;
    }
    setActiveId(null);
  }, [projectsLoading, list, config?.activeProjectId]);

  // 应用 activeId 变更：模块变量 + SSE 重连 + 工作区查询失效重取。
  useEffect(() => {
    if (activeId === undefined) return;
    setActiveProjectId(activeId);
    sseManager.reconnect();
    // Project-scoped pages load from the updated project header on mount.
  }, [activeId, qc]);

  // 列表进度：当前项目的任务/导出 SSE 触发刷新；其余项目靠轮询兜底（SSE 按 projectId 隔离）。
  useEffect(() => {
    let timer: number | undefined;
    const refresh = () => {
      if (timer != null) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void qc.invalidateQueries({ queryKey: ['projects'] });
        void qc.invalidateQueries({ queryKey: ['projects', 'stats'] });
      }, PROJECT_LIST_SSE_DEBOUNCE_MS);
    };
    const unsubTasks = sseManager.subscribe('tasks', refresh);
    const unsubExport = sseManager.subscribe('export-progress', refresh);
    return () => {
      if (timer != null) window.clearTimeout(timer);
      unsubTasks();
      unsubExport();
    };
  }, [qc]);

  const switchTo = useCallback((id: number): Promise<void> => {
      setActiveProjectId(id);
      setActiveId(id);
      void activateProject(id).catch((error) => {
        console.warn('保存当前项目失败', error);
      });
      return Promise.resolve();
    }, []);

  const createAndSwitch = useCallback(
    async (name: string, description?: string): Promise<Project> => {
      const created = await createProject({ name, description });
      // 创建响应本身很快；不要 await 重型 GET /projects（会拉大纲进度）才关弹窗。
      const optimistic: Project = {
        ...created,
        progress: created.progress ?? 0,
        isComplete: created.isComplete ?? false,
        resumeStep: created.resumeStep ?? 'document-analysis',
      };
      qc.setQueryData<Project[]>(['projects'], (prev) => mergeCreatedProjectIntoList(prev, optimistic));
      void qc.invalidateQueries({ queryKey: ['projects'] });
      await switchTo(created.id);
      return created;
    },
    [qc, switchTo],
  );

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['projects'] });
  }, [qc]);

  const value = useMemo<ProjectContextValue>(() => {
    const active = activeId != null ? list.find((p) => p.id === activeId) ?? null : null;
    return {
      projects: list,
      activeProjectId: activeId ?? null,
      activeProject: active,
      loading: projectsLoading,
      resolved: activeId !== undefined,
      switchTo,
      createAndSwitch,
      refresh,
    };
  }, [list, activeId, projectsLoading, switchTo, createAndSwitch, refresh]);

  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

export function useProject(): ProjectContextValue {
  const ctx = useContext(ProjectContext);
  if (!ctx) throw new Error('useProject 必须在 ProjectProvider 内使用');
  return ctx;
}
