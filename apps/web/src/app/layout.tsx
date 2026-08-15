import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Goofs Factory",
  description: "Interactive stream segments, generated from primitives",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
