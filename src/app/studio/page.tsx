'use client';

import { usePathname } from 'next/navigation';
import dynamic from 'next/dynamic';

const StudioApp = dynamic(() => import('@/components/studio/StudioApp'), {
  ssr: false,
  loading: () => (
    <div className="hx hx-start" role="status">
      Opening imHAX…
    </div>
  ),
});

export default function StudioPage() {
  return <StudioApp startSimple={usePathname() !== '/studio'} />;
}
