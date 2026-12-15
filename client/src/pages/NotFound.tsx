import { Link } from 'react-router-dom';

import { Card, EmptyState, buttonClass } from '../components/ui';

export function NotFoundPage() {
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <Card className="w-full max-w-md">
        <EmptyState
          title="Page not found"
          description="That address does not match anything in RenewRadar. Check the link, or go back to the dashboard."
          action={
            <Link to="/" className={buttonClass('primary')}>
              Go to RenewRadar
            </Link>
          }
        />
      </Card>
    </div>
  );
}
