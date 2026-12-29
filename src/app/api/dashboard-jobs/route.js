import { NextResponse } from "next/server";
import {
  createDashboardJob,
  getDashboardJob,
  cancelDashboardJob,
  listDashboardJobs,
  DASHBOARD_JOB_POLL_MS,
} from "@/lib/db/dashboardJobs";
import { getDashboardJobHandler } from "@/lib/db/dashboardJobHandlers";

export const dynamic = "force-dynamic";

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const kind = typeof body?.kind === "string" ? body.kind : "";
  if (!kind) {
    return NextResponse.json({ error: "kind is required" }, { status: 400 });
  }

  const handler = getDashboardJobHandler(kind);
  if (!handler) {
    return NextResponse.json({ error: `Unknown job kind: ${kind}` }, { status: 400 });
  }

  try {
    const job = await createDashboardJob(kind, body?.payload || {}, handler);
    return NextResponse.json({ jobId: job.id, pollMs: DASHBOARD_JOB_POLL_MS }, { status: 202 });
  } catch (error) {
    return NextResponse.json(
      { error: error?.message || "Could not start the operation" },
      { status: 400 }
    );
  }
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");

  if (id) {
    const job = await getDashboardJob(id);
    if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });
    return NextResponse.json({ job });
  }

  const jobs = (await listDashboardJobs()).filter(
    (j) => j.status === "queued" || j.status === "running"
  );
  return NextResponse.json({ jobs, pollMs: DASHBOARD_JOB_POLL_MS });
}

export async function DELETE(request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });

  const ok = await cancelDashboardJob(id);
  if (!ok) return NextResponse.json({ error: "Job not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
