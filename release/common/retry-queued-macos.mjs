// Re-run a Release / Release · Finalize run when its only failures are macOS jobs cancelled
// before a hosted runner was assigned. Used from a separate workflow or a dispatcher run because
// a run cannot re-run itself while it is still in progress.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const QUEUE_ANNOTATION = "not acquired by Runner of type hosted";

const args = process.argv.slice(2);
function value(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

const runId = value("--run");
if (!/^\d+$/.test(runId ?? "")) {
  console.error("usage: retry-queued-macos.mjs --run <run_id> [--once] [--max-attempts N]");
  process.exit(2);
}
const once = args.includes("--once");
const maxAttempts = Number(value("--max-attempts") ?? 4);
if (!Number.isInteger(maxAttempts) || maxAttempts < 2) {
  console.error("--max-attempts must be an integer of at least 2");
  process.exit(2);
}
const repository = process.env.GH_REPO;
if (!repository) {
  console.error("GH_REPO is required");
  process.exit(2);
}

function gh(...ghArgs) {
  return execFileSync("gh", ghArgs, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function isMacQueueJob(job) {
  return /\/ Package and sign$/.test(job.name) || /^Verify macOS \(/.test(job.name);
}

function runState() {
  return JSON.parse(gh("api", `repos/${repository}/actions/runs/${runId}`));
}

function retryCandidates(run) {
  const pages = JSON.parse(
    gh(
      "api",
      `repos/${repository}/actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100`,
      "--paginate",
      "--slurp",
    ),
  );
  const jobs = pages.flatMap((page) => page.jobs ?? []);
  const blocked = jobs
    .filter((job) => job.status === "completed")
    .filter((job) => !["success", "skipped", "neutral"].includes(job.conclusion ?? ""));
  const queued = blocked.filter(
    (job) => job.conclusion === "cancelled" && job.runner_id === 0 && isMacQueueJob(job),
  );
  if (blocked.length === 0 || queued.length !== blocked.length) return [];
  for (const job of queued) {
    const annotations = gh(
      "api",
      `repos/${repository}/check-runs/${job.id}/annotations?per_page=100`,
    );
    if (!annotations.includes(QUEUE_ANNOTATION)) return [];
  }
  return queued;
}

function inspect() {
  const run = runState();
  if (run.status !== "completed") return { state: "pending", run };
  if (run.conclusion !== "failure") return { state: "done", run };
  if (run.run_attempt >= maxAttempts) return { state: "done", run };
  const queued = retryCandidates(run);
  if (queued.length === 0) return { state: "done", run, queued };
  gh("api", "-X", "POST", `repos/${repository}/actions/runs/${runId}/rerun-failed-jobs`);
  const message =
    `Attempt ${run.run_attempt} of run ${runId}: hosted macOS runner was not acquired for ` +
    `${queued.map((job) => job.name).join(", ")}; re-ran failed jobs.`;
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### macOS queue retry\n\n${message}\n`);
  }
  return { state: "retried", run, queued };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  if (once) {
    const result = inspect();
    if (result.state !== "retried") {
      console.log(`Run ${runId}: no macOS queue retry needed (${result.state}).`);
    }
    return;
  }
  for (;;) {
    const result = inspect();
    if (result.state === "retried") {
      const attempt = result.run.run_attempt;
      // Wait until the new attempt leaves the completed state so the same attempt is not re-run twice.
      for (let i = 0; i < 40; i += 1) {
        await sleep(3000);
        const current = runState();
        if (current.status !== "completed" || current.run_attempt > attempt) break;
      }
      continue;
    }
    if (result.state === "done") {
      console.log(`Run ${runId} finished with attempt ${result.run.run_attempt}, nothing more to retry.`);
      if (process.env.GITHUB_STEP_SUMMARY) {
        appendFileSync(
          process.env.GITHUB_STEP_SUMMARY,
          `Run ${runId}: attempt ${result.run.run_attempt}, no further macOS queue retry needed.\n`,
        );
      }
      return;
    }
    await sleep(15000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
