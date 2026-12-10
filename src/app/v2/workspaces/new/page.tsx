import { getCurrentUserId } from "@/lib/v2/workspace/auth";
import { NewCaseForm } from "./new-case-form";
export const dynamic = "force-dynamic";
export default async function NewWorkspacePage() {
  return <NewCaseForm userId={await getCurrentUserId()} />;
}
