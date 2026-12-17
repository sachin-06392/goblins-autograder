import { Brand, ModeBanner } from "@/components/Brand";
import { NewAssignmentForm } from "@/components/NewAssignmentForm";

export const dynamic = "force-dynamic";

export default function NewAssignment() {
  return (
    <div className="wrap">
      <Brand />
      <ModeBanner />
      <h1>New assignment</h1>
      <p className="sub">
        Put one problem per box. We&rsquo;ll draft a rubric for each — you can change it before you
        hand out the code.
      </p>
      <NewAssignmentForm />
    </div>
  );
}
