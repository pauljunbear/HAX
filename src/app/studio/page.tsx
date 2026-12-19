'use client';

import { useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import StudioApp from '@/components/studio/StudioApp';

const emptySubscribe = () => () => {};

export default function StudioPage() {
  const pathname = usePathname();
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  if (!mounted) {
    return (
      <div className="hx hx-start" role="status">
        Opening imHAX…
      </div>
    );
  }

  return <StudioApp startSimple={pathname !== '/studio'} />;
}
