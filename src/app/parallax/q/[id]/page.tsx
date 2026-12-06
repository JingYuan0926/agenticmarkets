import { Suspense } from "react";
import { QuestionDetail } from "@/components/parallax-app/QuestionDetail";

export default function QuestionPage({ params }: PageProps<"/parallax/q/[id]">) {
  return (
    <Suspense fallback={<p className="text-sm text-zinc-500">Loading question…</p>}>
      <QuestionFromParams params={params} />
    </Suspense>
  );
}

async function QuestionFromParams({ params }: { params: PageProps<"/parallax/q/[id]">["params"] }) {
  const { id } = await params;
  return <QuestionDetail id={id} />;
}
