import { useState } from 'react';

interface WorkflowRefreshButtonProps {
  onClick: () => Promise<void> | void;
}

export default function WorkflowRefreshButton({ onClick }: WorkflowRefreshButtonProps) {
  const [refreshing, setRefreshing] = useState(false);
  const handleClick = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onClick();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <button
      type="button"
      className="secondary-action knowledge-refresh-action"
      onClick={() => { void handleClick(); }}
      disabled={refreshing}
      aria-busy={refreshing}
      aria-label="刷新当前项目状态"
      title="刷新当前项目状态"
    >
      刷新
    </button>
  );
}
