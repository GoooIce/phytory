import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useWorkbench } from './store.ts';

interface Props {
  /** Route id; a change remounts the boundary so a new view starts clean. */
  routeKey: string;
  children: ReactNode;
}

interface State {
  message: string | null;
}

/**
 * A route that throws must not take the shell with it. The panel keeps its
 * header, tabs and store; the failed view is replaced by a notice that names
 * the error and offers the two moves that always work: retry the view, or go
 * back to the canvas.
 */
export class RouteBoundary extends Component<Props, State> {
  override state: State = { message: null };

  static getDerivedStateFromError(error: unknown): State {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    // Keep the console record: the fallback is for the user, not for diagnosis.
    console.error('[workbench] route crashed', this.props.routeKey, error, info.componentStack);
  }

  override componentDidUpdate(previous: Props): void {
    if (previous.routeKey !== this.props.routeKey && this.state.message !== null) {
      this.setState({ message: null });
    }
  }

  override render(): ReactNode {
    if (this.state.message === null) return this.props.children;
    return (
      <section className="wb-route-crash" role="alert" data-route-crash={this.props.routeKey}>
        <h1>这个视图渲染失败</h1>
        <p data-route-crash-message="">{this.state.message}</p>
        <p className="wb-route-crash-note">
          数据可能不符合契约。其他视图仍可用；回到画布不会丢改动。
        </p>
        <div className="wb-route-crash-actions">
          <button
            type="button"
            className="wb-toolbar-btn"
            onClick={() => this.setState({ message: null })}
            data-route-crash-retry=""
          >
            重试这个视图
          </button>
          <button
            type="button"
            className="wb-toolbar-btn"
            onClick={() => {
              this.setState({ message: null });
              useWorkbench.getState().setRoute('canvas');
            }}
            data-route-crash-canvas=""
          >
            返回画布
          </button>
        </div>
      </section>
    );
  }
}
