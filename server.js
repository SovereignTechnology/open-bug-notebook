const http = require("http");
const fs = require("fs");
const path = require("path");

const DB_PATH = process.env.BUG_DB_PATH || path.join(__dirname, "data", "bugs.json");
const PORT = process.env.PORT || 4000;

// Bug ids come from the URL and the request body: keep the map prototype-free so an
// id like "__proto__" or "constructor" can never reach Object.prototype.
function readDB() {
  try {
    return Object.assign(Object.create(null), JSON.parse(fs.readFileSync(DB_PATH, "utf8")));
  } catch (err) {
    if (err.code === "ENOENT") return Object.create(null);
    err.storage = true; // tells sendError this is not bad input
    throw err;
  }
}

function writeDB(data) {
  const body = JSON.stringify(data);
  const tmp = DB_PATH + ".tmp";
  try {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    // Rename is atomic, so a crash mid-save never leaves a half-written DB_PATH.
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, DB_PATH);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* report the original error */ }
    err.storage = true;
    throw err;
  }
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    req.setEncoding("utf8");
    let body = "";
    req.on("data", (c) => {
      body += c;
      if (body.length > 5e6) { req.destroy(); reject(new Error("too large")); }
    });
    req.on("end", () => {
      try { resolve(JSON.parse(body)); } catch { reject(new Error("bad json")); }
    });
  });
}

function json(res, code, data) {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

function sendError(res, err) {
  if (!err.storage) return json(res, 400, { error: err.message });
  console.error("storage error:", err);
  return json(res, 500, { error: "storage error" });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  if (req.method === "GET" && p === "/bugs") {
    try {
      const db = readDB();
      const bugs = Object.values(db).sort((a, b) => b.created - a.created);
      return json(res, 200, bugs);
    } catch (e) {
      e.storage = true; // GET takes no input, so any failure comes from the stored data
      return sendError(res, e);
    }
  }

  if (req.method === "POST" && p === "/bugs") {
    try {
      const bug = await parseBody(req);
      if (!bug.id || !bug.title) return json(res, 400, { error: "id and title required" });
      const db = readDB();
      if (db[bug.id]) return json(res, 409, { error: "bug already exists" });
      db[bug.id] = bug;
      writeDB(db);
      return json(res, 201, bug);
    } catch (e) {
      return sendError(res, e);
    }
  }

  const commentsMatch = p.match(/^\/bugs\/([^/]+)\/comments$/);
  if (req.method === "POST" && commentsMatch) {
    const id = commentsMatch[1];
    try {
      const comment = await parseBody(req);
      if (!comment || typeof comment !== "object" || Array.isArray(comment)) {
        return json(res, 400, { error: "comment object required" });
      }
      const db = readDB();
      if (!db[id]) return json(res, 404, { error: "not found" });
      db[id].comments = [...(db[id].comments || []), comment];
      writeDB(db);
      return json(res, 201, db[id]);
    } catch (e) {
      return sendError(res, e);
    }
  }

  if (req.method === "PUT" && p.startsWith("/bugs/")) {
    const id = p.slice(6);
    try {
      // Comments are only appended via POST /bugs/:id/comments, so a stale
      // client can never overwrite them here.
      const { comments, ...update } = await parseBody(req);
      const db = readDB();
      if (!db[id]) return json(res, 404, { error: "not found" });
      db[id] = { ...db[id], ...update, id };
      writeDB(db);
      return json(res, 200, db[id]);
    } catch (e) {
      return sendError(res, e);
    }
  }

  json(res, 404, { error: "not found" });
});

server.listen(PORT, () => console.log(`bugs server on :${PORT}`));
