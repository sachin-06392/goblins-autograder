import type { Metadata, Viewport } from "next";
import { Lexend, Nunito, Plus_Jakarta_Sans } from "next/font/google";
import { DEFAULT_THEME, themeBootScript } from "@/lib/theme";
import "./globals.css";

// Self-hosted at build time by next/font: no request to Google from a
// student's browser, and no layout shift while a webfont loads.
const nunito = Nunito({ subsets: ["latin"], variable: "--font-nunito", display: "swap" });
const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-jakarta", display: "swap" });
const lexend = Lexend({ subsets: ["latin"], variable: "--font-lexend", display: "swap" });

export const metadata: Metadata = {
  title: "Goblins Auto-Grader",
  description: "Make an assignment, let students show their work, get it graded.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Students draw on a canvas; a stray pinch-zoom mid-stroke is maddening.
  maximumScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // suppressHydrationWarning: the boot script may change data-theme before
    // React hydrates, which is the point of it.
    <html
      lang="en"
      data-theme={DEFAULT_THEME}
      className={`${nunito.variable} ${jakarta.variable} ${lexend.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
