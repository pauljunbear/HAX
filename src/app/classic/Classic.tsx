'use client';

import dynamic from 'next/dynamic';
import '../../styles/apple-colors.css';
import '../../styles/light-theme.css';

export default dynamic(() => import('@/components/EditorApp'), { ssr: false });
