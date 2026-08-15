import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "The Game Engine",
  description: "Run an AI game studio. Opus 5 plans, a cheap flash model builds.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
