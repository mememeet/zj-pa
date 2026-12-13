import { writeFile } from "node:fs/promises";
import { client, config, privateConfig } from "./client.mjs";

const role = process.argv[2];
if (!["buyer", "seller", "broker"].includes(role)) throw Error("Role required");
const c = await client(role),
  boot = await c.call("bootstrap");
let assistant = boot.assistants.find((a) => a.role === role);
if (!assistant) assistant = (await c.call("createAssistant", { role })).assistant;
await c.call("registerRunner", { publicKey: c.account.publicKey, label: "本机联调执行器" });
if (
  !boot.connections.some(
    (x) => x.assistant_ids.includes(assistant.id) && x.settings.execution === "local",
  )
)
  await c.call("saveConnection", {
    label: "本机模型",
    settings: { execution: "local", model: "gemma-4-E4B-local" },
    assistantIds: [assistant.id],
  });
const privateValue = await config();
privateValue.reviewAccounts[role].assistantId = assistant.id;
await writeFile(privateConfig, JSON.stringify(privateValue, null, 2), { mode: 0o600 });
console.log(JSON.stringify({ role, assistantReady: true, runnerRegistered: true, model: "local" }));
process.exit(0);
