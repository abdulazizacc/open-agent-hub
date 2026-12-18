import { Link } from 'react-router-dom'

export default function NotFoundPage() {
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">404</p>
          <h1>Page not found</h1>
          <p className="page-lede">That page does not exist.</p>
        </div>
      </header>
      <Link className="button primary" to="/">
        Back to dashboard
      </Link>
    </div>
  )
}
