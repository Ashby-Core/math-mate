// PROTOTYPE — throwaway, dev-only route: /prototype/handwriting?variant=A|B
// Tests Claude vision on handwritten Work (docs/adr/0001). Delete once answered.

import { notFound } from "next/navigation";
import { Suspense } from "react";
import HandwritingPrototype from "./HandwritingPrototype";

export const dynamic = "force-dynamic";

export default function HandwritingPrototypePage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense>
      <HandwritingPrototype />
    </Suspense>
  );
}
