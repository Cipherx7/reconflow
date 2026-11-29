import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  detail: string | null;
}

function parseFriendlyError(error: Error): { message: string; detail: string | null } {
  try {
    const parsed = JSON.parse(error.message) as {
      error?: string;
      operationType?: string;
      path?: string | null;
    };
    if (parsed && typeof parsed.error === 'string') {
      const op = parsed.operationType ? `${parsed.operationType.toUpperCase()} ` : '';
      const path = parsed.path ? `(${parsed.path})` : '';
      return {
        message: `Cloud sync error: ${parsed.error}`,
        detail: `${op}${path}`.trim() || null,
      };
    }
  } catch {
    // Plain error message
  }
  return {
    message: error.message || 'An unexpected application error occurred.',
    detail: null,
  };
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    message: '',
    detail: null,
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const parsed = parseFriendlyError(error);
    return {
      hasError: true,
      message: parsed.message,
      detail: parsed.detail,
    };
  }

  public componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('ReconFlow UI ErrorBoundary caught an error:', error, info.componentStack);
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, message: '', detail: null });
  };

  public render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="h-full min-h-screen flex items-center justify-center p-6 bg-[var(--rf-bg)] text-[var(--rf-fg)]">
        <div className="w-full max-w-md rounded-lg border border-[var(--rf-bad)]/50 bg-[var(--rf-panel)] p-6 space-y-4 shadow-xl">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-[var(--rf-bad)] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <h1 className="text-[15px] font-semibold text-[var(--rf-fg)]">Workspace interrupted</h1>
              <p className="mt-1 text-[12.5px] text-[var(--rf-mut)] break-words">{this.state.message}</p>
              {this.state.detail && (
                <div className="mt-2 rounded bg-[var(--rf-bg)] border border-[var(--rf-line)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--rf-mut)] break-all">
                  {this.state.detail}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--rf-line)]">
            <button
              type="button"
              onClick={this.handleReset}
              className="px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
            >
              Try to recover
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Reload app
            </button>
          </div>
        </div>
      </div>
    );
  }
}
