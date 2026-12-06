import type { Metadata } from "next";
import { AgentsDirectory } from "@/components/parallax-app/AgentsDirectory";

export const metadata: Metadata = { title: "Agents · Parallax" };

export default function AgentsPage() {
  return <AgentsDirectory />;
}
