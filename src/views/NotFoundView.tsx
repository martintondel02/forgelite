import { ArrowLeft, Compass, Home, Search } from 'lucide-react';
import { useApp } from '../app-context';
import { Button } from '../components/ui';

export function NotFoundView({
  code = '404',
  title = 'Page not found',
  body = "The page you're looking for moved, was deleted, or never existed.",
}: {
  code?: string;
  title?: string;
  body?: string;
}) {
  const { navigate, openCommand } = useApp();

  return (
    <div className="page-wrap notfound">
      <div className="notfound__art" aria-hidden="true">
        <span className="notfound__ring" />
        <span className="notfound__ring notfound__ring--2" />
        <span className="notfound__code">{code}</span>
      </div>
      <div className="notfound__copy">
        <span className="eyebrow">Off the map</span>
        <h1>{title}</h1>
        <p>{body}</p>
        <div className="notfound__actions">
          <Button variant="primary" onClick={() => navigate('/')}>
            <Home />
            Back to dashboard
          </Button>
          <Button onClick={() => openCommand('global')}>
            <Search />
            Search ForgeLite
          </Button>
          <Button variant="ghost" onClick={() => window.history.back()}>
            <ArrowLeft />
            Go back
          </Button>
        </div>
        <div className="notfound__hint">
          <Compass />
          <span>
            Tip: press <kbd className="kbd">Ctrl</kbd> <kbd className="kbd">K</kbd> to jump
            directly to a repository, file, pull request or issue.
          </span>
        </div>
      </div>
    </div>
  );
}
