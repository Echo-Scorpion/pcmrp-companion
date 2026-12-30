import { Component } from 'react';
import type { ReactNode, ErrorInfo } from 'react';
import { sidecarCall } from '../hooks/useSidecar';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  /** When set, shows a "Switch to Table view" button linking to this URL */
  tableViewUrl?: string;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error.message, info.componentStack);
    sidecarCall('log_event', {
      event: 'react_error',
      error: error.message,
      component_stack: info.componentStack,
    }).catch(() => {});
    sidecarCall('log_error', {
      component: info.componentStack?.split('\n')[1]?.trim() ?? 'unknown',
      error: error.message,
      stack: error.stack ?? '',
    }).catch(() => {});
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleReport = () => {
    const errorDetail = this.state.error
      ? `${this.state.error.message}\n\n${this.state.error.stack ?? ''}`
      : 'Unknown error';
    navigator.clipboard.writeText(errorDetail).catch(() => {});
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      return (
        <div className="flex flex-col items-center justify-center h-full gap-4 p-8">
          <h2 className="text-lg font-semibold text-error">Something went wrong</h2>
          <p className="text-sm text-steel max-w-md text-center">
            {this.state.error?.message ?? 'An unexpected error occurred.'}
          </p>
          <div className="flex items-center gap-3">
            <button
              onClick={() => this.setState({ hasError: false, error: null })}
              className="px-4 py-2 bg-surface-3 text-lift rounded hover:bg-surface-4 cursor-pointer text-sm"
            >
              Try Again
            </button>
            <button
              onClick={this.handleReload}
              className="px-4 py-2 bg-sky/15 text-sky rounded hover:bg-sky/25 cursor-pointer text-sm"
            >
              Reload
            </button>
            <button
              onClick={this.handleReport}
              className="px-4 py-2 bg-surface-3 text-steel rounded hover:bg-surface-4 cursor-pointer text-sm"
              title="Copy error details to clipboard"
            >
              Report
            </button>
            {this.props.tableViewUrl && (
              <button
                onClick={() => {
                  this.setState({ hasError: false, error: null });
                  window.location.href = this.props.tableViewUrl!;
                }}
                className="px-4 py-2 bg-warning/15 text-warning rounded hover:bg-warning/25 cursor-pointer text-sm"
              >
                Switch to Table View
              </button>
            )}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
