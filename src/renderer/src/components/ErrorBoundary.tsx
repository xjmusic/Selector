import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  /** Shown in the fallback so the user knows which part failed. */
  area: string
  children: ReactNode
}

interface State {
  error: Error | null
}

/**
 * Contains a render failure to one area of the app. The shell wraps each screen
 * separately so a broken screen never takes the rail (or playback) down with it.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[${this.props.area}] render failed`, error, info.componentStack)
  }

  override render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="empty" role="alert">
        <h2>{this.props.area} hit a problem</h2>
        <p className="error-text">{error.message || String(error)}</p>
        <button type="button" className="btn" onClick={() => this.setState({ error: null })}>
          Try again
        </button>
      </div>
    )
  }
}
