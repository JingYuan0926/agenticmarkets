import { parallaxHandlers } from "@/lib/parallax/server/handlers";

/** GET a stored document by hash (?network=&questionId=). See src/lib/parallax/server/handlers.ts. */
export async function GET(request: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  return parallaxHandlers().getDocument(request, hash);
}

export function OPTIONS(request: Request) {
  return parallaxHandlers().options(request);
}
