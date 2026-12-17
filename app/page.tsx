import { Brand, ModeBanner } from "@/components/Brand";
import { Goblin } from "@/components/Goblin";
import { JoinForm } from "@/components/JoinForm";

export const dynamic = "force-dynamic";

export default function Home() {
  return (
    <div className="wrap">
      <Brand />
      <ModeBanner />

      <section className="hero">
        <div className="rise">
          <span className="eyebrow">✏️ Show your working. Get it marked.</span>
          <h1>
            Homework marked in <span className="hl">seconds</span>, not Sunday nights.
          </h1>
          <p className="sub">
            Write your problems and hand out a class code. Students solve them on a whiteboard, and
            every answer comes back marked step by step, with a kind note on what to fix.
          </p>
        </div>
        <div className="hero-art" aria-hidden>
          <div className="blob" />
          <Goblin mood="wave" size={300} bob />
          <div className="floaty" style={{ top: "10%", left: "0%" }}>
            ✅ 3 × 12 = 36
          </div>
          <div className="floaty" style={{ bottom: "14%", right: "0%", animationDelay: "1.2s" }}>
            ⭐ 9 / 10
          </div>
        </div>
      </section>

      <div className="roles">
        <div className="card role-card lift rise rise-2">
          <div className="icon" style={{ background: "var(--sun-soft)" }}>🎒</div>
          <h2>I&rsquo;m a student</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            Type the code your teacher gave you.
          </p>
          <JoinForm />
        </div>

        <div className="card role-card lift rise rise-3">
          <div className="icon" style={{ background: "var(--primary-soft)" }}>🍎</div>
          <h2>I&rsquo;m a teacher</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            No account, no email. You get a private link to come back to — bookmark it.
          </p>
          <a href="/teacher/new" style={{ textDecoration: "none" }}>
            <button className="big block" style={{ marginTop: 6 }}>
              Make an assignment
            </button>
          </a>
          <p className="muted" style={{ marginBottom: 0 }}>
            We draft a rubric for every problem. You can change it.
          </p>
        </div>
      </div>

      <div className="steps">
        <div className="step">
          <span className="n">1</span>
          <div>
            <strong>Write the problems</strong>
            <div className="muted">Add an answer if you have one. It makes marking sharper.</div>
          </div>
        </div>
        <div className="step">
          <span className="n">2</span>
          <div>
            <strong>Students show their working</strong>
            <div className="muted">On a whiteboard, on any tablet or laptop.</div>
          </div>
        </div>
        <div className="step">
          <span className="n">3</span>
          <div>
            <strong>See every score</strong>
            <div className="muted">Tap any mark to see the work and change it.</div>
          </div>
        </div>
      </div>

      <p className="muted" style={{ marginTop: 28, textAlign: "center" }}>
        Real-time feedback is off in the auto-grader. Students see their score after they submit —
        not while they work.
      </p>
    </div>
  );
}
