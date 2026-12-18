// The content hash of a spec as the engine computes it (see lib/graph/canonical).

import { useEffect, useMemo, useState } from 'react';
import type { Spec } from '@/api/types';
import { canonicalJson, specHash } from '@/lib/graph/canonical';

export function useSpecHash(spec: Spec): { hash: string | null; ready: boolean } {
  const [state, setState] = useState<{ hash: string | null; ready: boolean }>({ hash: null, ready: false });
  const text = useMemo(() => canonicalJson(spec), [spec]);
  useEffect(() => {
    let active = true;
    setState({ hash: null, ready: false });
    specHash(spec).then(
      (hash) => active && setState({ hash, ready: true }),
      () => active && setState({ hash: null, ready: true }),
    );
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  return state;
}
