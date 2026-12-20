// OpenCode (`opencode acp`) tools → shared ToolMap presentation.
import { diffFromEdits, firstLine, num, str, type Presented, type Rel, type ToolMap } from "../../tools.ts";

type Rec = Record<string, any>;

function ocPath(a: Rec): string {
  return str(a.filePath) ?? str(a.file_path) ?? str(a.path) ?? str(a.dirPath) ?? "";
}

export const OPENCODE_TOOLS: ToolMap = {
  names: {
    bash: "bash",
    shell: "bash",
    read: "read",
    edit: "edit",
    write: "write",
    apply_patch: "edit",
    grep: "search",
    glob: "search",
    list: "search",
    webfetch: "web_fetch",
    websearch: "web_search",
    "web-search_web_search": "web_search",
    task: "agent",
  },
  present(name: string, a: Rec, rel: Rel): Presented | null {
    const lower = name.toLowerCase();
    if (lower === "bash" || lower === "shell") {
      const command = str(a.command) ?? "";
      return { title: command ? `$ ${firstLine(command)}` : "Shell", detail: { type: "bash", command } };
    }
    if (lower === "read") {
      const path = ocPath(a);
      const offset = num(a.offset);
      const limit = num(a.limit);
      let range = "";
      if (offset !== undefined && limit !== undefined) range = `:${offset}-${offset + limit - 1}`;
      else if (offset !== undefined) range = `:${offset}`;
      return {
        title: `Read ${rel(path)}${range}`,
        detail: { type: "read", path, ...(offset !== undefined ? { offset } : {}), ...(limit !== undefined ? { limit } : {}) },
      };
    }
    if (lower === "edit") {
      const path = ocPath(a);
      const diff = diffFromEdits(rel(path), {
        oldText: str(a.oldString) ?? str(a.old_string) ?? str(a.oldText) ?? "",
        newText: str(a.newString) ?? str(a.new_string) ?? str(a.newText) ?? "",
      });
      return { title: `Edit ${rel(path)}`, detail: { type: "edit", path, diff } };
    }
    if (lower === "write") {
      const path = ocPath(a);
      const content = str(a.content);
      return {
        title: `Write ${rel(path)}`,
        detail: { type: "write", path, ...(content !== undefined ? { bytes: Buffer.byteLength(content) } : {}) },
      };
    }
    if (lower === "grep" || lower === "glob" || lower === "list") {
      const path = ocPath(a);
      const query = str(a.pattern) ?? str(a.query);
      if (lower === "list") {
        return { title: `List ${rel(path || ".")}`, detail: { type: "search", tool: "ls", ...(path ? { path } : {}) } };
      }
      const verb = lower === "grep" ? "Grep" : "Find";
      const tool = lower === "grep" ? "grep" : "find";
      return {
        title: `${verb} ${query ?? ""}${path ? ` in ${rel(path)}` : ""}`.trim(),
        detail: { type: "search", tool, ...(query ? { query } : {}), ...(path ? { path } : {}) },
      };
    }
    if (lower === "webfetch") {
      const url = str(a.url);
      return { title: `Fetch ${url ?? ""}`.trim(), detail: { type: "web", tool: "fetch", ...(url ? { url } : {}) } };
    }
    if (lower === "websearch" || lower === "web-search_web_search" || lower === "web_search") {
      const query = str(a.query);
      return { title: `Search the web${query ? ` for ${firstLine(query, 80)}` : ""}`, detail: { type: "web", tool: "search", ...(query ? { query } : {}) } };
    }
    if (lower === "task") {
      const description = str(a.description) ?? str(a.prompt) ?? "";
      const agentType = str(a.subagent_type) ?? str(a.agent);
      return {
        title: `Agent ${firstLine(description, 80)}`.trim(),
        detail: { type: "agent", description, ...(agentType ? { agentType } : {}) },
      };
    }
    return null;
  },
  exitCode(r, isError) {
    if ("exit_code" in r) return num(r.exit_code) ?? null;
    if ("exitCode" in r) return num(r.exitCode) ?? null;
    if ("exit" in r) return num(r.exit) ?? null;
    if (r.metadata && typeof r.metadata === "object") {
      const m = r.metadata as Rec;
      if ("exit" in m) return num(m.exit) ?? null;
      if ("exit_code" in m) return num(m.exit_code) ?? null;
      if ("exitCode" in m) return num(m.exitCode) ?? null;
    }
    return isError ? null : 0;
  },
};
