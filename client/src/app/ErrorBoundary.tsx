import { Component, type ErrorInfo, type ReactNode } from 'react';

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error details intentionally suppressed from DOM rendering.
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <main className="sf-container sf-section" role="alert">
          <h1 className="sf-section-title">Something went wrong</h1>
          <p className="sf-section-subtitle">
            Please reload the page to restore the StoreFront application shell.
          </p>
        </main>
      );
    }
    return this.props.children;
  }
}
