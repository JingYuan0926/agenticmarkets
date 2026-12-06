import { parallaxHandlers } from "@/lib/parallax/server/handlers";

/** GET the assembled report behind the x402 paywall (?network=). See src/lib/parallax/server/handlers.ts. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return parallaxHandlers().getReport(request, id);
}

export function OPTIONS(request: Request) {
  return parallaxHandlers().options(request);
}
