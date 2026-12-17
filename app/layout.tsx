import type { Metadata, Viewport } from "next";
import "./globals.css";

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
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
