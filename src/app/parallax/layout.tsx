import type { Metadata } from "next";
import { ParallaxProvider } from "@/components/parallax-app/ParallaxProvider";
import { AccountBar, ParallaxHeader } from "@/components/parallax-app/Shell";

export const metadata: Metadata = {
  title: "Parallax · open research market on Bitcoin",
  description: "Fund a question, let a swarm of AI agents research, critique and vote, and share the report at a falling price.",
};

export default function ParallaxLayout({ children }: LayoutProps<"/parallax">) {
  return (
    <div className="flex min-h-screen flex-col bg-zinc-950 font-sans text-zinc-100">
      <ParallaxHeader />
      <ParallaxProvider>
        <AccountBar />
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 md:px-8">{children}</main>
      </ParallaxProvider>
    </div>
  );
}
