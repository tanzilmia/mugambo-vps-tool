import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Mugambo — Server Toolkit",
  description: "A local, visual workspace for your Linux server.",
};

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
