import type { Metadata } from "next";
import Playground from "./_components/Playground";

export const metadata: Metadata = {
  title: "Tachi Playground",
  description: "Interactive playground for every Tachi SDK, SatVM, MCP and Taurus Vault function on Bitcoin Signet.",
};

export default function PlaygroundPage() {
  return <Playground />;
}
