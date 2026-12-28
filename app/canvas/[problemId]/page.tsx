import { notFound } from "next/navigation";
import UserNavbar from "@/app/UserNavbar";
import { requireUser } from "@/app/queries/auth";
import CanvasTutor from "./CanvasTutor";

// Dev-only Canvas tutor, beside the chat tutor until cutover. Enrollment and
// the sequential unlock are enforced by POST /api/canvas-sessions.
export default async function CanvasPage({ params }: { params: Promise<{ problemId: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const { problemId } = await params;
  await requireUser();

  return (
    <div className="min-h-screen bg-gray-50">
      <UserNavbar />
      <CanvasTutor problemId={problemId} />
    </div>
  );
}
