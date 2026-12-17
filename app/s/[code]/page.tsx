import { Brand, ModeBanner } from "@/components/Brand";
import { StudentFlow } from "@/components/StudentFlow";

export const dynamic = "force-dynamic";

export default async function StudentPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return (
    <div className="student-shell">
      <Brand />
      <ModeBanner />
      <StudentFlow code={code.toUpperCase()} />
    </div>
  );
}
