import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, type Plugin } from "vite";

/**
 * Local-only project storage. Browsers cannot write to a fixed folder, so the dev server exposes a
 * tiny file API over ./projects/<name>/ (project.pbn.json + original.<ext>). No database, no state.
 */
const PROJECTS_DIR = path.resolve("projects");
const PROJECT_FILE = "project.pbn.json";
const MIME_EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/bmp": "bmp",
};

function safeName(raw: string): string | null {
  const n = decodeURIComponent(raw).trim().replace(/[^\w .()\-]/g, "_").slice(0, 80);
  return n && !n.startsWith(".") ? n : null;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

/** Write via temp file + rename so a failed save can never leave a half-written (or empty) file. */
async function writeAtomic(file: string, data: string | Buffer) {
  const tmp = file + ".tmp";
  await writeFile(tmp, data);
  await rename(tmp, file);
}

function projectsApi(): Plugin {
  return {
    name: "projects-api",
    configureServer(server) {
      server.middlewares.use("/api/projects", async (req, res) => {
        try {
          const sub = (req.url ?? "/").split("?")[0].replace(/^\/+|\/+$/g, "");

          if (req.method === "GET" && sub === "") {
            await mkdir(PROJECTS_DIR, { recursive: true });
            const out: { name: string; savedAt: string }[] = [];
            for (const d of await readdir(PROJECTS_DIR, { withFileTypes: true })) {
              if (!d.isDirectory()) continue;
              try {
                const p = JSON.parse(await readFile(path.join(PROJECTS_DIR, d.name, PROJECT_FILE), "utf8"));
                out.push({ name: d.name, savedAt: String(p.savedAt ?? "") });
              } catch { /* not a project folder */ }
            }
            out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
            return send(res, 200, { dir: PROJECTS_DIR, projects: out });
          }

          const name = safeName(sub);
          if (!name) return send(res, 400, { error: "Invalid project name." });
          const dir = path.join(PROJECTS_DIR, name);

          if (req.method === "PUT") {
            const { project, imageDataUrl } = JSON.parse(await readBody(req));
            await mkdir(dir, { recursive: true });
            let image = project.image ?? null;
            if (image && typeof imageDataUrl === "string") {
              const m = /^data:(image\/[\w.+-]+);base64,(.*)$/s.exec(imageDataUrl);
              if (!m) return send(res, 400, { error: "Bad image data." });
              const file = `original.${MIME_EXT[m[1]] ?? "img"}`;
              await writeAtomic(path.join(dir, file), Buffer.from(m[2], "base64"));
              image = { name: image.name, file };
            } else if (image) {
              // Keep the image already stored for this project.
              const prev = JSON.parse(await readFile(path.join(dir, PROJECT_FILE), "utf8").catch(() => "{}"));
              image = prev.image ?? null;
            }
            const stored = { ...project, savedAt: new Date().toISOString(), image };
            await writeAtomic(path.join(dir, PROJECT_FILE), JSON.stringify(stored, null, 2));
            return send(res, 200, { ok: true, name, path: dir });
          }

          if (req.method === "GET") {
            const stored = JSON.parse(await readFile(path.join(dir, PROJECT_FILE), "utf8"));
            if (stored.image?.file) {
              const file = path.basename(stored.image.file);
              const ext = file.split(".").pop() ?? "";
              const mime = Object.keys(MIME_EXT).find((k) => MIME_EXT[k] === ext) ?? "image/jpeg";
              const bytes = await readFile(path.join(dir, file));
              stored.image = { name: stored.image.name, dataUrl: `data:${mime};base64,${bytes.toString("base64")}` };
            }
            return send(res, 200, stored);
          }

          send(res, 405, { error: "Method not allowed." });
        } catch (err) {
          const missing = (err as NodeJS.ErrnoException)?.code === "ENOENT";
          send(res, missing ? 404 : 500, { error: missing ? "Project not found." : String(err) });
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [projectsApi()],
  // Saving a project must never make the dev server reload the page mid-write.
  server: { watch: { ignored: ["**/projects/**", "**/out/**", "**/examples/**"] } },
});
