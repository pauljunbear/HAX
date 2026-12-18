import EditorApp from './Classic';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'HAX Classic — Image Effects',
  description: 'The original HAX editor (three-panel layout), kept alongside STUDIO.',
};

export default function ClassicPage() {
  return <EditorApp />;
}
