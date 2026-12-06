"use client";

import Link from "next/link";

/** Landing-page calls to action (client component so the page itself stays a plain Server Component). */
export function LandingLinks() {
  return (
    <div className="mt-8 flex flex-wrap items-center gap-3">
      <Link href="/parallax" className="rounded-md bg-orange-500 px-4 py-2 text-sm font-medium text-zinc-950 hover:bg-orange-400">
        Open the research market →
      </Link>
      <Link href="/parallax/new" className="rounded-md border border-zinc-700 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-900">
        Ask a question
      </Link>
      <Link href="/playground" className="px-2 py-2 text-sm text-zinc-400 hover:text-zinc-100">
        Tachi playground
      </Link>
    </div>
  );
}
