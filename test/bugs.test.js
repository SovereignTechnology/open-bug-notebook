const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const SERVER = path.join(__dirname, "..", "server.js");

let tmpDir;
let server;
let base;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function waitForListening(child) {
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error("server did not start: " + out)), 10000);
    child.stdout.on("data", (d) => {
      out += d;
      if (out.includes("bugs server on")) { clearTimeout(timer); resolve(); }
    });
    child.stderr.on("data", (d) => { out += d; });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited (${code}): ${out}`));
    });
  });
}

async function request(method, p, body) {
  const res = await fetch(base + p, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

function makeBug(id) {
  return { id, title: "Bug " + id, status: "open", created: Date.now(), comments: [] };
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bug-notebook-test-"));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), BUG_DB_PATH: path.join(tmpDir, "bugs.json") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForListening(server);
});

after(() => {
  if (server) server.kill();
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("a bug title survives a UTF-8 character split across request chunks", async (t) => {
  const bug = { ...makeBug("split-utf8"), title: "José" };
  const payload = Buffer.from(JSON.stringify(bug));
  const split = payload.indexOf(Buffer.from("é")) + 1;
  const chunks = [payload.subarray(0, split), payload.subarray(split)].map((chunk) =>
    Buffer.concat([Buffer.from(`${chunk.length.toString(16)}\r\n`), chunk, Buffer.from("\r\n")]),
  );
  const { hostname, port, host } = new URL(base);
  const socket = net.createConnection({ host: hostname, port: Number(port) });
  t.after(() => socket.destroy());

  const response = await new Promise((resolve, reject) => {
    let raw = "";
    socket.setNoDelay(true);
    socket.setEncoding("utf8");
    socket.setTimeout(5000, () => socket.destroy(new Error("timed out waiting for the POST response")));
    socket.on("error", reject);
    socket.on("data", (text) => { raw += text; });
    socket.on("end", () => resolve(raw));
    socket.on("connect", () => {
      const headers = [
        "POST /bugs HTTP/1.1",
        `Host: ${host}`,
        "Content-Type: application/json",
        "Transfer-Encoding: chunked",
        "Connection: close",
        "",
        "",
      ].join("\r\n");
      socket.write(Buffer.concat([Buffer.from(headers), chunks[0]]));
      const second = setTimeout(() => {
        socket.write(Buffer.concat([chunks[1], Buffer.from("0\r\n\r\n")]));
      }, 50);
      socket.once("close", () => clearTimeout(second));
    });
  });

  assert.match(response, /^HTTP\/1\.1 201 /);
  const list = await request("GET", "/bugs");
  assert.equal(list.status, 200);
  const stored = list.body.find((entry) => entry.id === bug.id);
  assert.equal(stored?.title, bug.title, "Stored title must preserve the split UTF-8 character");
});

test("a comment appended via the comments endpoint survives a stale status PUT", async () => {
  const created = await request("POST", "/bugs", makeBug("stale1"));
  assert.equal(created.status, 201);
  const staleCopy = created.body; // what an old tab holds: no comments

  const commented = await request("POST", "/bugs/stale1/comments", { author: "A", text: "screenshots", ts: 1 });
  assert.equal(commented.status, 201);
  assert.equal(commented.body.comments.length, 1);

  // Old tab changes the status, sending its stale copy of the bug.
  const put = await request("PUT", "/bugs/stale1", { ...staleCopy, status: "fixed" });
  assert.equal(put.status, 200);
  assert.equal(put.body.status, "fixed");
  assert.deepEqual(put.body.comments, [{ author: "A", text: "screenshots", ts: 1 }]);

  const list = await request("GET", "/bugs");
  const stored = list.body.find((b) => b.id === "stale1");
  assert.equal(stored.status, "fixed");
  assert.equal(stored.comments.length, 1);
  assert.equal(stored.comments[0].text, "screenshots");
});

test("two concurrent comment appends both persist", async () => {
  assert.equal((await request("POST", "/bugs", makeBug("concurrent1"))).status, 201);

  const [a, b] = await Promise.all([
    request("POST", "/bugs/concurrent1/comments", { author: "A", text: "first", ts: 1 }),
    request("POST", "/bugs/concurrent1/comments", { author: "B", text: "second", ts: 2 }),
  ]);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);

  const list = await request("GET", "/bugs");
  const stored = list.body.find((x) => x.id === "concurrent1");
  assert.deepEqual(stored.comments.map((c) => c.text).sort(), ["first", "second"]);
});

test("appending a comment to an unknown bug returns 404", async () => {
  const res = await request("POST", "/bugs/does-not-exist/comments", { author: "A", text: "hi", ts: 1 });
  assert.equal(res.status, 404);
});

test("re-POSTing an existing id returns 409 and does not overwrite", async () => {
  assert.equal((await request("POST", "/bugs", makeBug("dup1"))).status, 201);
  await request("POST", "/bugs/dup1/comments", { author: "A", text: "keep me", ts: 1 });

  const again = await request("POST", "/bugs", { ...makeBug("dup1"), title: "overwritten" });
  assert.equal(again.status, 409);

  const list = await request("GET", "/bugs");
  const stored = list.body.find((x) => x.id === "dup1");
  assert.equal(stored.title, "Bug dup1");
  assert.equal(stored.comments.length, 1);
});

test("__proto__ and constructor ids cannot reach Object.prototype", async () => {
  const polluted = await request("POST", "/bugs/__proto__/comments", { author: "X", text: "polluted", ts: 1 });
  assert.equal(polluted.status, 404);
  const junk = await request("PUT", "/bugs/constructor", { title: "junk" });
  assert.equal(junk.status, 404);

  const { comments, ...noComments } = makeBug("clean1");
  assert.equal((await request("POST", "/bugs", noComments)).status, 201);
  assert.equal((await request("POST", "/bugs/clean1/comments", { author: "A", text: "mine", ts: 2 })).status, 201);

  const list = await request("GET", "/bugs");
  const stored = list.body.find((x) => x.id === "clean1");
  assert.deepEqual(stored.comments.map((c) => c.text), ["mine"]);
  assert.equal(list.body.some((x) => x.id === "constructor"), false);
});

test("an unparsable bugs.json answers 500 on every route and is left untouched", async () => {
  const dbPath = path.join(tmpDir, "bugs.json");
  const broken = Buffer.from('{"a":');
  fs.writeFileSync(dbPath, broken);
  try {
    for (const [method, p, body] of [
      ["GET", "/bugs"],
      ["POST", "/bugs", makeBug("lost1")],
      ["POST", "/bugs/a/comments", { author: "A", text: "hi", ts: 1 }],
      ["PUT", "/bugs/a", { status: "fixed" }],
    ]) {
      const res = await request(method, p, body);
      assert.equal(res.status, 500, `${method} ${p}`);
      assert.deepEqual(res.body, { error: "storage error" });
      assert.deepEqual(fs.readFileSync(dbPath), broken);
    }
    // Bad input is still the client's fault.
    assert.equal((await request("POST", "/bugs", {})).status, 400);
  } finally {
    fs.rmSync(dbPath, { force: true });
  }
});

test("with no bugs.json, GET returns [] and POST creates the file", async () => {
  const dbPath = path.join(tmpDir, "bugs.json");
  fs.rmSync(dbPath, { force: true });

  const list = await request("GET", "/bugs");
  assert.equal(list.status, 200);
  assert.deepEqual(list.body, []);
  assert.equal(fs.existsSync(dbPath), false);

  assert.equal((await request("POST", "/bugs", makeBug("first1"))).status, 201);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(dbPath, "utf8"))), ["first1"]);
});

test("a save leaves only bugs.json in the directory", async () => {
  assert.equal((await request("POST", "/bugs", makeBug("tidy1"))).status, 201);
  assert.deepEqual(fs.readdirSync(tmpDir), ["bugs.json"]);
});
