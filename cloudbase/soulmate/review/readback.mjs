import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { config } from "./client.mjs";

const c = await config(),
  roles = ["buyer", "seller", "broker", "ops"],
  workers = [],
  pending = new Map();
async function remote(role) {
  const w = new Worker(new URL("./role-client.mjs", import.meta.url), { workerData: { role } });
  workers.push(w);
  await new Promise((resolve, reject) => {
    w.once("error", reject);
    w.on("message", (m) => {
      if (m.ready) resolve();
      else {
        const p = pending.get(m.id);
        if (p) {
          pending.delete(m.id);
          m.error ? p.reject(Error(m.error)) : p.resolve(m.data);
        }
      }
    });
  });
  return (op, input = {}) =>
    new Promise((resolve, reject) => {
      const id = randomUUID();
      pending.set(id, { resolve, reject });
      w.postMessage({ id, op, input });
    });
}
const api = Object.fromEntries(
  await Promise.all(roles.map(async (role) => [role, await remote(role)])),
);
try {
  const states = {};
  for (const role of ["buyer", "seller", "broker"])
    states[role] = await api[role]("state", { assistantId: c.reviewAccounts[role].assistantId });
  const buyer = states.buyer,
    bootstrap = await api.buyer("bootstrap"),
    journey = buyer.journeys.cases.find((x) => x.id === c.reviewCaseId),
    seller = states.seller;
  const remoteBuild = JSON.parse(await readFile("/private/tmp/soulmate-cloud-probe.json", "utf8")),
    localBuild = JSON.parse(
      await readFile(new URL("../.build/function/build-info.json", import.meta.url), "utf8"),
    );
  const migrations = JSON.parse(
    await readFile(
      new URL("../evidence/2026-12-07-agent/migrations.json", import.meta.url),
      "utf8",
    ),
  );
  const matched = [];
  for (const [name, hash] of Object.entries(migrations)) {
    const sql = await readFile(new URL(`../migrations/${name}`, import.meta.url));
    if (createHash("sha256").update(sql).digest("hex") !== hash) throw Error("Migration mismatch");
    matched.push(name);
  }
  const output = {
    isolated: true,
    realPayment: false,
    transaction: {
      status: journey.status,
      buyerResult: journey.data.result_buyer,
      sellerResult: journey.data.result_seller,
      evidence: journey.evidence.map((e) => e.kind),
      terms: journey.data.terms,
      handlingBuyer: journey.data.handling_buyer?.status,
      handlingSeller: journey.data.handling_seller?.status,
      listingStatus: seller.business.list.find((l) => l.id === c.reviewListing).status,
    },
    agent: {
      title: buyer.assistant.name,
      privateMemoryCount: bootstrap.memories.filter(
        (m) => m.assistant_id === c.reviewAccounts.buyer.assistantId,
      ).length,
      jobs: buyer.jobs.map((j) => ({ kind: j.kind, status: j.status })),
      steps: buyer.steps.map((s) => ({ tool: s.tool_name, status: s.status })),
      materials: buyer.assets.map((a) => ({ name: a.name, mime: a.mime, size: a.size_bytes })),
      pendingSuggestions: buyer.proposals
        .filter((p) => p.status === "pending")
        .map((p) => ({ label: p.label, summary: p.summary })),
    },
    migrations: matched,
    deployedModulesMatch:
      JSON.stringify(remoteBuild.build.modules) === JSON.stringify(localBuild.modules),
    cloudRuntime: {
      node: remoteBuild.node,
      contract: remoteBuild.runtime,
      asyncWakeAccepted: remoteBuild.asyncWakeAccepted,
    },
  };
  await writeFile(
    new URL("../evidence/2026-12-07-agent/verification.json", import.meta.url),
    JSON.stringify(output, null, 2),
  );
  console.log(
    JSON.stringify({
      transaction: output.transaction,
      agentTitle: output.agent.title,
      pendingSuggestions: output.agent.pendingSuggestions.length,
      materials: output.agent.materials.length,
      migrations: matched.length,
      moduleParity: output.deployedModulesMatch,
    }),
  );
} finally {
  await Promise.all(workers.map((w) => w.terminate()));
}
