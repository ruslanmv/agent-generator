import { lazy, type ComponentType } from 'react';
import { ErrorState } from '@/components/ui/feedback';

/**
 * Load a page's code only when its route is opened. If the code cannot be fetched (the
 * server is unreachable, or a newer build replaced the file), the page says so and offers
 * a reload instead of leaving a blank screen.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyPage<M extends Record<string, any>, K extends keyof M & string>(
  load: () => Promise<M>,
  name: K,
): ComponentType {
  return lazy(() =>
    load().then(
      (module) => ({ default: module[name] as ComponentType }),
      (error: unknown) => ({
        default: function PageLoadFailed() {
          return (
            <div className="ag-page" style={{ maxWidth: 640 }}>
              <ErrorState
                title="This page couldn't be loaded"
                error={error instanceof Error ? error : new Error(String(error))}
                onRetry={() => window.location.reload()}
              />
            </div>
          );
        },
      }),
    ),
  );
}
