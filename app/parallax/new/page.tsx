import type { Metadata } from "next";
import { NewQuestionForm } from "@/components/parallax/NewQuestionForm";

export const metadata: Metadata = { title: "Ask a question · Parallax" };

export default function NewQuestionPage() {
  return <NewQuestionForm />;
}
