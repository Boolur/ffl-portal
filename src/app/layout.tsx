import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Providers } from "./providers";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { ImpersonationProvider } from "@/lib/impersonation";
import { UserRole } from "@prisma/client";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { getPortalRevisions } from '@/lib/portalRevisionQueries';
import { PersistentDashboardShell } from '@/components/layout/DashboardShell';

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "BISU Home Loans Portal",
  description: "Loan Workflow Management System",
  icons: {
    icon: "/favicon.ico",
    shortcut: "/favicon.ico",
    apple: "/bisu-icon.png",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const session = await getServerSession(authOptions);
  const initialRole =
    (session?.user?.activeRole as UserRole | undefined) ||
    (session?.user?.role as UserRole | undefined) ||
    UserRole.LOAN_OFFICER;
  const initialRevisions = session?.user?.id && initialRole !== UserRole.MEDIA
    ? await getPortalRevisions().catch(() => undefined)
    : undefined;
  const availableRoles =
    ((session?.user?.roles as UserRole[] | undefined) || []).length > 0
      ? (session?.user?.roles as UserRole[])
      : [initialRole];

  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        <Providers session={session}>
          <ImpersonationProvider initialRole={initialRole} availableRoles={availableRoles}>
            <PersistentDashboardShell initialRevisions={initialRevisions}>{children}</PersistentDashboardShell>
          </ImpersonationProvider>
          <SpeedInsights />
        </Providers>
      </body>
    </html>
  );
}
