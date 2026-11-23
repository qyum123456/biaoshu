import { Component, type ErrorInfo, type ReactNode } from 'react';

interface RenderErrorBoundaryProps {
  children: ReactNode;
}

interface RenderErrorBoundaryState {
  error: Error | null;
}

/** Keeps a page render failure visible and recoverable instead of leaving a blank root. */
export default class RenderErrorBoundary extends Component<RenderErrorBoundaryProps, RenderErrorBoundaryState> {
  state: RenderErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): RenderErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[render-boundary] page render failed', error, info.componentStack);
  }

  private retry = (): void => {
    this.setState({ error: null });
  };

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="render-error-state" role="alert">
        <h1>页面加载失败</h1>
        <p>当前页面遇到运行错误，项目数据不会被清空。可以先重试，仍失败时刷新页面。</p>
        <div className="render-error-actions">
          <button type="button" onClick={this.retry}>重试页面</button>
          <button type="button" onClick={() => window.location.reload()}>刷新页面</button>
        </div>
      </main>
    );
  }
}
