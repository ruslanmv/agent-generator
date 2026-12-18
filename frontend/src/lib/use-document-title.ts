import { useEffect } from 'react';

/** Keep `document.title` in step with the page. */
export function useDocumentTitle(title: string | null | undefined): void {
  useEffect(() => {
    if (!title) return;
    const previous = document.title;
    document.title = `${title} · Agent Generator`;
    return () => {
      document.title = previous;
    };
  }, [title]);
}

