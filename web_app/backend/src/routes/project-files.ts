import { Router, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { getDb } from "../db/mongo.js";
import type { ProjectDocument } from "../types.js";

// Read-only views of the markdown folders of a project (ported from benders_tui/ts-plotter),
// listed under "Files" in the sidebar.
const router = Router({ mergeParams: true });

// Folders shown, in order. With groupJson, the JSON files and the plots/ folder (PNG files) of a
// folder are listed under a "results" node of that folder.
export const FILE_SECTIONS = [
  { key: "artefacts", title: "Artefacts", folder: ".artefact", groupJson: false },
  { key: "experiments", title: "Experiments", folder: ".experiments", groupJson: true },
];

interface FileNode {
  name: string;
  path: string;
  size?: number; // set on data files, which are listed but not opened
  image?: boolean; // set on PNG files, shown as images
  children?: FileNode[];
}

// Folders first, markdown files only; hidden entries (.git) and empty folders are left out.
function fileTree(dir: string, rel: string, groupJson: boolean): FileNode[] {
  const nodes: FileNode[] = [];
  const dataFiles: FileNode[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const node: FileNode = { name: entry.name, path: path.join(rel, entry.name) };
    const lower = entry.name.toLowerCase();
    if (entry.isDirectory()) {
      node.children = fileTree(path.join(dir, entry.name), node.path, groupJson);
      if (node.children.length > 0) (groupJson && lower === "plots" ? dataFiles : nodes).push(node);
    } else if (entry.isFile() && lower.endsWith(".md")) {
      nodes.push(node);
    } else if (groupJson && entry.isFile() && lower.endsWith(".png")) {
      node.image = true;
      nodes.push(node);
    } else if (groupJson && entry.isFile() && lower.endsWith(".json")) {
      node.size = fs.statSync(path.join(dir, entry.name)).size;
      dataFiles.push(node);
    }
  }
  if (dataFiles.length > 0) {
    let results = nodes.find((n) => n.children && n.name === "results");
    if (!results) {
      results = { name: "results", path: path.join(rel, "results"), children: [] };
      nodes.push(results);
    }
    results.children!.push(...dataFiles);
    results.children!.sort((a, b) => Number(!a.children) - Number(!b.children) || a.name.localeCompare(b.name));
  }
  return nodes.sort((a, b) => Number(!a.children) - Number(!b.children) || a.name.localeCompare(b.name));
}

export async function projectPath(projectId: string): Promise<string | null> {
  const project = await getDb().collection<ProjectDocument>("projects").findOne({ project_id: projectId });
  return project?.path ?? null;
}

/** The file `rel` inside `root`, or null when it resolves outside it. realpath so that neither
 *  ".." nor a symlink can read outside the folder. Throws when the file does not exist. */
export function insideFolder(root: string, rel: string): string | null {
  const realRoot = fs.realpathSync(root);
  const file = fs.realpathSync(path.resolve(realRoot, rel));
  return file.startsWith(realRoot + path.sep) ? file : null;
}

/** Resolves ?path= of a file request to a file of the section's folder; answers the error itself. */
async function resolveFile(req: any, res: Response, extension: string): Promise<string | null> {
  const section = FILE_SECTIONS.find((s) => s.key === req.params.section);
  const rel = req.query.path;
  if (!section) {
    res.status(404).json({ error: `unknown section: ${req.params.section}` });
    return null;
  }
  if (typeof rel !== "string" || !rel.toLowerCase().endsWith(extension)) {
    res.status(400).json({ error: `path to a ${extension} file required` });
    return null;
  }
  const root = await projectPath(req.params.projectId);
  if (!root) {
    res.status(404).json({ error: "project not found" });
    return null;
  }
  try {
    const file = insideFolder(path.join(root, section.folder), rel);
    if (!file) res.status(400).json({ error: `path outside ${section.folder}` });
    return file;
  } catch {
    res.status(404).json({ error: `file not found: ${rel}` });
    return null;
  }
}

/**
 * GET /projects/:projectId/files
 * The sections whose folder exists in the project, each with its tree.
 */
router.get("/", async (req, res) => {
  try {
    const root = await projectPath((req.params as { projectId: string }).projectId);
    if (!root) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const sections = FILE_SECTIONS.filter((s) => fs.existsSync(path.join(root, s.folder))).map((s) => {
      try {
        return { ...s, tree: fileTree(path.join(root, s.folder), "", s.groupJson) };
      } catch (e) {
        return { ...s, tree: [], error: `could not list ${s.folder}: ${(e as Error).message}` };
      }
    });
    res.json(sections);
  } catch (err: any) {
    console.error("[project-files GET /]", err);
    res.status(500).json({ error: err?.message ?? String(err) });
  }
});

/**
 * GET /projects/:projectId/files/:section/file?path=
 * The content of a markdown file.
 */
router.get("/:section/file", async (req, res) => {
  const file = await resolveFile(req, res, ".md");
  if (file) res.json({ content: fs.readFileSync(file, "utf8") });
});

/**
 * GET /projects/:projectId/files/:section/image?path=
 * A PNG file.
 */
router.get("/:section/image", async (req, res) => {
  const file = await resolveFile(req, res, ".png");
  // The folders are dot folders, which sendFile refuses by default; insideFolder already checked the path.
  if (file) res.sendFile(file, { dotfiles: "allow" });
});

export default router;
