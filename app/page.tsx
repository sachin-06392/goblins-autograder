import { Brand, ModeBanner } from "@/components/Brand";
import { JoinForm } from "@/components/JoinForm";

export const dynamic = "force-dynamic";

export default function Home() {
  return (
    <div className="wrap">
      <Brand />
      <ModeBanner />

      <h1>Grade a set of handwritten work in the time it takes to make a coffee.</h1>
      <p className="sub">
        Write your problems, check the rubric we draft for you, and hand out a class code. Students
        show their working on a whiteboard; you get every score and a note on what each one actually
        did.
      </p>

      <div className="row" style={{ gap: 16, alignItems: "stretch" }}>
        <div className="card" style={{ flex: "1 1 320px", marginBottom: 0 }}>
          <h2>I&rsquo;m a teacher</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            No account, no email. You get a private link to come back to — bookmark it.
          </p>
          <a href="/teacher/new">
            <button className="big" style={{ marginTop: 8 }}>
              Make an assignment
            </button>
          </a>
        </div>

        <div className="card" style={{ flex: "1 1 320px", marginBottom: 0 }}>
          <h2>I&rsquo;m a student</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            Type the code your teacher gave you.
          </p>
          <JoinForm />
        </div>
      </div>

      <p className="muted" style={{ marginTop: 28 }}>
        Real-time feedback is off in the auto-grader. Students see their score after they submit —
        not while they work.
      </p>
    </div>
  );
}
