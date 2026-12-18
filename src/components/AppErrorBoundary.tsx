import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
}

export class AppErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false }

  static getDerivedStateFromError(): State {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unexpected app error', error, info)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="app-shell">
          <main className="app-main">
            <div className="empty-state" role="alert">
              <h1>Something went wrong</h1>
              <p>Reload the page to try again. Data already saved on your private server is safe.</p>
              <div className="empty-state-action">
                <button
                  type="button"
                  className="button primary"
                  onClick={() => window.location.reload()}
                >
                  Reload page
                </button>
              </div>
            </div>
          </main>
        </div>
      )
    }

    return this.props.children
  }
}
