import { Component, Fragment, type ReactNode } from 'react';

interface FaultBoundaryProps {
  readonly children: ReactNode;
}

interface FaultBoundaryState {
  readonly hasFailed: boolean;
  /** Goes up with each Draw again, so that everything below starts afresh rather than with what failed. */
  readonly drawing: number;
}

/**
 * Whatever goes wrong while the panel is drawn, it never stays blank. What failed isn't shown, because its text can hold
 * the server's words and means nothing to the user. Nothing is logged either: a log is one more place for a secret.
 */
export class FaultBoundary extends Component<FaultBoundaryProps, FaultBoundaryState> {
  override state: FaultBoundaryState = { hasFailed: false, drawing: 0 };

  static getDerivedStateFromError(): Partial<FaultBoundaryState> {
    return { hasFailed: true };
  }

  override render() {
    const { hasFailed, drawing } = this.state;
    if (!hasFailed) return <Fragment key={drawing}>{this.props.children}</Fragment>;
    return (
      <main className="scrolls">
        <div className="notice" role="alert">
          <div className="problem">
            <p className="summary">The SidePiper panel ran into a problem while drawing itself.</p>
            <p>Nothing you have open was changed: your files and conversations are as they were.</p>
            <p>Choose Draw again. If the problem comes back, run &quot;Developer: Reload Window&quot;.</p>
          </div>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasFailed: false, drawing: drawing + 1 });
            }}
          >
            Draw again
          </button>
        </div>
      </main>
    );
  }
}
