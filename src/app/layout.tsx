import './globals.css';
import '../styles/apple-colors.css';
import '../styles/light-theme.css';
import '../styles/hax-system.css';
import '../styles/darkroom.css';
import '../styles/shoot.css';
import '../styles/press.css';
import '../styles/mask.css';
import '../styles/mask-motion.css';
import '../styles/timeline.css';
import '../styles/subject.css';
import '../styles/spatial.css';
import '../styles/print-room.css';
import '../styles/stocks.css';
import '../styles/taste.css';
import '../styles/recipeExplorer.css';
import '../styles/development.css';
import '../styles/print-pair.css';
import '../styles/print-fitting.css';
import '../styles/stock-collection.css';
import '../styles/canvas-editor.css';
import '../styles/quick-dial.css';
import '../styles/quick-pills.css';
import '../styles/canvas-handles.css';
import '../styles/directions-wall.css';
import '../styles/effect-picker.css';
import type { Metadata } from 'next';
import { Fraunces, Hanken_Grotesk, JetBrains_Mono } from 'next/font/google';

// HAX type system: Fraunces (display) · Hanken Grotesk (text) · JetBrains Mono (data)
const fraunces = Fraunces({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  style: ['normal', 'italic'],
  variable: '--font-fraunces',
});

const hanken = Hanken_Grotesk({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-hanken',
});

const jetbrains = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-jetbrains',
});

export const metadata: Metadata = {
  title: 'imHAX Studio',
  description: 'Mix filters, compare film stocks and export editable recipes on your device.',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'HAX',
  },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0b0b0c',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark theme-hax">
      <head>
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
      </head>
      <body className={`${fraunces.variable} ${hanken.variable} ${jetbrains.variable}`}>
        <svg style={{ position: 'absolute', width: 0, height: 0 }} aria-hidden="true">
          <defs>
            <filter id="lg-dist">
              <feTurbulence baseFrequency="0.01 0.03" numOctaves="3" seed="2" type="fractalNoise" />
              <feDisplacementMap in="SourceGraphic" scale="70" />
            </filter>
          </defs>
        </svg>
        <main className="min-h-screen">{children}</main>
      </body>
    </html>
  );
}
