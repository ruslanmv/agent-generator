// Save a change to the account preferences and keep the last error for the screen.

import { useCallback, useState } from 'react';
import type { AccountPreferences } from '@/lib/new-agent-defaults';
import { usePreferences } from '@/lib/preferences';

export function useSavePreferences() {
  const { update: apply, saving } = usePreferences();
  const [error, setError] = useState<Error | null>(null);
  const update = useCallback(
    async (change: (current: AccountPreferences) => AccountPreferences): Promise<boolean> => {
      setError(null);
      try {
        await apply(change);
        return true;
      } catch (err) {
        setError(err as Error);
        return false;
      }
    },
    [apply],
  );
  return { update, saving, error };
}
