import { Brand, ModeBanner } from "@/components/Brand";
import { NewAssignmentForm } from "@/components/NewAssignmentForm";

export const dynamic = "force-dynamic";

export default function NewAssignment() {
  return (
    <div className="wrap">
      <Brand />
      <ModeBanner />
      <span className="eyebrow">🍎 For teachers</span>
      <h1 style={{ marginTop: 8 }}>New assignment</h1>
      <p className="sub">
        Put one problem per box. We&rsquo;ll draft a rubric for each — you can change it before you
        hand out the code.
      </p>
      <NewAssignmentForm />
    </div>
  );
}
