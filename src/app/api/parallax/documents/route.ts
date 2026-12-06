import { parallaxHandlers } from "@/lib/parallax/server/handlers";

/** POST {network, doc} + X-Parallax-Auth → {hash, uri}. See src/lib/parallax/server/handlers.ts. */
export function POST(request: Request) {
  return parallaxHandlers().uploadDocument(request);
}

export function OPTIONS(request: Request) {
  return parallaxHandlers().options(request);
}
