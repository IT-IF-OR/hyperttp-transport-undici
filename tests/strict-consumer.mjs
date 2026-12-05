import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const installedVersion = (name) =>
  JSON.parse(readFileSync(require.resolve(`${name}/package.json`), "utf8")).version;
const typescript = installedVersion("typescript");
const nodeTypes = installedVersion("@types/node");
const fixture = mkdtempSync(join(tmpdir(), "transport-undici-consumer-"));
const env = { ...process.env };
delete env.NODE_PATH;
delete env.NODE_OPTIONS;
delete env.BUN_OPTIONS;

function run(command, args, timeout = 60_000) {
  console.log(`> ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: fixture,
    env,
    encoding: "utf8",
    timeout,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} failed (signal: ${result.signal ?? "none"})`);
  return result.stdout;
}

const runtimeSource = `
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { UndiciTransport } from ${JSON.stringify(packageJson.name)};
import { Dispatcher, Pool } from "undici/index.js";

const server = createServer((request, response) => {
  response.writeHead(200, { "content-type": "text/plain" });
  response.end(request.method + " " + request.url);
});
let owned;
let external;
let dispatcher;
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const request = { protocol: "rest", method: "GET", url: "/consumer", headers: {} };
  const checkResponse = async (transport) => {
    const response = await transport.execute(request);
    assert.equal(response.status, 200);
    assert.ok(response.body instanceof Uint8Array);
    assert.equal(new TextDecoder().decode(response.body), "GET /consumer");
  };

  owned = new UndiciTransport({ baseUrl: origin });
  await checkResponse(owned);
  await owned.close();
  await assert.rejects(() => owned.execute(request));

  dispatcher = new Pool(origin);
  assert.ok(dispatcher instanceof Dispatcher);
  external = new UndiciTransport({ baseUrl: origin, dispatcher });
  await checkResponse(external);
  await external.close();
  await external.destroy();
  assert.equal(dispatcher.closed, false);
  assert.equal(dispatcher.destroyed, false);
  await checkResponse(external);
  await dispatcher.close();
  assert.equal(dispatcher.closed, true);
  await assert.rejects(() => external.execute(request));
  console.log("Loopback requests and pool/dispatcher lifecycle passed in " +
    (process.versions.bun ? "Bun " + process.versions.bun : "Node " + process.version));
} finally {
  try {
    await Promise.all([owned?.destroy(), external?.destroy(), dispatcher?.destroy()]);
  } finally {
    const closed = new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    server.closeAllConnections();
    await closed;
  }
}
`;

try {
  const fixtureRelative = relative(realpathSync(root), realpathSync(fixture));
  assert.ok(
    isAbsolute(fixtureRelative) || fixtureRelative === ".." || fixtureRelative.startsWith("../"),
    "Consumer fixture must be outside the repository",
  );
  console.log(`Isolated consumer: ${fixture}`);
  console.log(`TypeScript ${typescript}; @types/node ${nodeTypes}`);
  const packResult = JSON.parse(
    run("npm", ["pack", root, "--ignore-scripts", "--json", "--pack-destination", fixture]),
  );
  // npm 12 keys pack results by package name; earlier versions return an array.
  const packed = Object.values(packResult);
  assert.equal(packed.length, 1);
  const tarball = join(fixture, packed[0].filename);
  assert.equal(dirname(tarball), fixture);
  writeFileSync(
    join(fixture, "package.json"),
    JSON.stringify({ name: "strict-consumer", private: true, type: "module" }),
  );
  run(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--save-exact",
      tarball,
      `typescript@${typescript}`,
      `@types/node@${nodeTypes}`,
    ],
    180_000,
  );
  writeFileSync(
    join(fixture, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        skipLibCheck: false,
        noEmit: true,
        types: ["node"],
      },
      files: ["consumer.ts"],
    }),
  );
  writeFileSync(
    join(fixture, "consumer.ts"),
    `import { UndiciTransport } from ${JSON.stringify(packageJson.name)};
import type { HyperTransport, TransportRequest, TransportResponse } from "@hyperttp/types";
import { Dispatcher, Pool } from "undici/index.js";

const dispatcher: Dispatcher = new Pool("http://127.0.0.1");
const config: ConstructorParameters<typeof UndiciTransport>[0] = {
  baseUrl: "http://127.0.0.1",
  dispatcher,
  network: { http2: false, maxConcurrent: 1 },
};
const transport = new UndiciTransport(config);
const publicTransport: HyperTransport = transport;
const request: TransportRequest = {
  protocol: "rest", method: "GET", url: "/consumer", headers: {},
};
const response: TransportResponse = await publicTransport.execute(request);
const protocols: readonly string[] = transport.protocols;
const configuredDispatcher: Dispatcher | undefined = transport.config.dispatcher;
void [response, protocols, configuredDispatcher];
await transport.close();
await transport.destroy();
await dispatcher.close();
`,
  );
  run(process.execPath, [join(fixture, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"]);
  writeFileSync(join(fixture, "consumer.mjs"), runtimeSource);
  run(process.execPath, ["consumer.mjs"], 30_000);
  run("bun", ["consumer.mjs"], 30_000);
  console.log("Strict packed-package consumer passed (types, Node, Bun).");
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
