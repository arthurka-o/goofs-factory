import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Goofs Factory",
  description: "Interactive stream segments, generated from primitives",
  icons: {
    icon: [
      { url: "/goof-mark.svg", type: "image/svg+xml" },
      { url: "/favicon-32.png", sizes: "32x32" },
    ],
    apple: "/apple-icon.png",
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
