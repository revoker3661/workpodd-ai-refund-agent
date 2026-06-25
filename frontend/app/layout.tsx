import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Workpodd AI Refund Agent",
  description: "AI-powered customer support for e-commerce refund processing",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body>{children}</body>
    </html>
  );
}
