import { Brand, ModeBanner } from "@/components/Brand";
import { TeacherDashboard } from "@/components/TeacherDashboard";

export const dynamic = "force-dynamic";

export default async function TeacherPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <div className="wrap wrap-wide">
      <Brand />
      <ModeBanner />
      <TeacherDashboard token={token} />
    </div>
  );
}
