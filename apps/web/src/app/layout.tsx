import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Space_Grotesk } from "next/font/google";
import { BottomNav } from "@/components/BottomNav";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { SupportWidget } from "@/components/SupportWidget";
import { AuthProvider } from "@/lib/auth-context";
import { ThemeProvider } from "@/lib/theme-context";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-inter",
  display: "swap",
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-space",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["500", "700", "800"],
  variable: "--font-jetbrains",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Lance Pro — Produtos novos com até 99% de desconto",
  description:
    "Dispute produtos novos e lacrados, com nota fiscal, pagamento via PIX e envio comprovado em vídeo.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="pt-BR"
      data-theme="emerald-stone"
      className={`${inter.variable} ${spaceGrotesk.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        {/* Aplica o tema publicado antes da primeira pintura (cópia local do tema do admin). */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var t=localStorage.getItem("lancepro_site_theme");if(t)document.documentElement.setAttribute("data-theme",t)}catch(e){}`,
          }}
        />
      </head>
      <body className="min-h-screen flex flex-col bg-ice text-ink antialiased">
        <AuthProvider>
          <ThemeProvider>
            <Header />
            <main className="flex-1 w-full max-w-7xl mx-auto px-4 pt-6 pb-28 md:pb-12">
              {children}
            </main>
            <Footer />
            <BottomNav />
            <SupportWidget />
          </ThemeProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
