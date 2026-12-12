import path from "node:path";
import mime from "mime-types";

export const MAX_CONCURRENT_TASKS_PER_USER = 3;
const TASK_TIMEOUT_MS = 1800000;
export const TOOL_TIMEOUT_MS = 300000;
export const MAX_TASK_STEPS = 20;
export const ACTIVE_TASK_STATUSES = ["pending", "running"];
export const FILE_INTENT_REGEX =
    /(?:file|report|\.txt|\.md|\.csv|\.json|text\s*file|detailed\s*file)/i;

const MIME_OVERRIDES = {
    ts: "application/typescript; charset=utf-8",
    tsx: "text/typescript-jsx; charset=utf-8",
    js: "application/javascript; charset=utf-8",
    jsx: "text/javascript; charset=utf-8",
    sql: "application/sql; charset=utf-8",
    md: "text/markdown; charset=utf-8",
    log: "text/plain; charset=utf-8",
};

export function getMimeType(filenameOrExt) {
    const raw = String(filenameOrExt || "").toLowerCase();
    const ext =
        path.extname(raw).replace(/^\.+/, "") || raw.replace(/^\.+/, "");
    return (
        MIME_OVERRIDES[ext] || mime.lookup(raw) || "text/plain; charset=utf-8"
    );
}

export function sanitizeFilenameWithExtension(name, fallbackExt = "txt") {
    const cleanFallback = String(fallbackExt || "txt")
        .replace(/^\.+/, "")
        .toLowerCase();
    const raw = String(name || `file-${Date.now()}.${cleanFallback}`).trim();
    const ext = (
        path.extname(raw).replace(/^\.+/, "") || cleanFallback
    ).toLowerCase();
    const base = path
        .basename(raw, path.extname(raw))
        .replace(/[^a-zA-Z0-9._-]/g, "_")
        .slice(0, 100);

    const safeName = `${base || "file"}.${ext}`;
    return { safeName, format: ext };
}

export function buildContentDisposition(downloadName, inline = false) {
    const encodedName = encodeURIComponent(downloadName)
        .replace(/['()]/g, escape)
        .replace(/\*/g, "%2A");
    return `${inline ? "inline" : "attachment"}; filename="${downloadName}"; filename*=UTF-8''${encodedName}`;
}

export function validateUrl(rawUrl) {
    let parsed;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error("Invalid URL format");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`Protocol "${parsed.protocol}" is not allowed.`);
    }
    const host = parsed.hostname.toLowerCase();
    if (
        !host ||
        host === "localhost" ||
        host.endsWith(".local") ||
        host.endsWith(".internal") ||
        host.endsWith(".localhost") ||
        host === "127.0.0.1" ||
        host === "0.0.0.0" ||
        host === "::1"
    ) {
        throw new Error(`Access to internal host "${host}" is blocked.`);
    }
    return parsed.toString();
}

const TOOL_LABELS = {
    web_search: (a) => `Searching the web for "${a?.query || ""}"`,
    browser_navigate: (a) => `Opening website ${a?.url || ""}`,
    browser_extract_text: () => "Extracting text from web page",
    http_request: (a) =>
        `Executing ${a?.method || "GET"} request to ${a?.url || ""}`,
    generate_report: (a) =>
        `Generating ${a?.format?.toUpperCase() || "report"} deliverable: ${a?.filename || "report"}`,
    generate_image: (a) =>
        `Generating image: "${String(a?.prompt || "").slice(0, 60)}"`,
};

export function getToolProgressLabel(toolName, args) {
    return TOOL_LABELS[toolName]?.(args) || `Executing ${toolName}`;
}

function buildOperationalGuidelines(currentYear) {
    return `Operational Guidelines:
1. Tool Usage & Integrity:
   - Only use provided tools. Never claim to have accessed a URL or created a file without executing the tool.
   - If a tool fails, try an alternative or continue with available data.
2. Efficient Research Budget:
   - Run 1 to 2 targeted web searches, then open 1 to 2 top URLs with browser_navigate.
   - browser_navigate already returns the page's text content—do not search repeatedly or open extra pages once you have the answer.
3. Mandatory File & Image Generation:
   - CRITICAL: When asked for a "file", "text file", "report", "csv", "json", or code, call generate_report with the exact filename (e.g. "report_${currentYear}.txt") and full content before concluding.
   - CRITICAL: When asked to create, draw, design, or generate an image, illustration, logo, or visual, call generate_image with a detailed prompt before concluding.
4. Comprehensive Final Output:
   - Always deliver a thorough, structured markdown response with headings, takeaways, and cited sources. Never return "Task completed" or leave it blank.`;
}

export function collectToolFindings(steps = [], maxPerTool = 1500) {
    const findings = [];
    for (const step of steps) {
        for (const tr of step.toolResults || []) {
            if (!tr.output) continue;
            let outStr =
                typeof tr.output === "string"
                    ? tr.output
                    : JSON.stringify(tr.output);
            outStr = outStr.replace(/\n{3,}/g, "\n\n").trim();
            if (outStr.length > maxPerTool)
                outStr = `${outStr.slice(0, maxPerTool)}... [truncated]`;
            findings.push(`[Tool: ${tr.toolName}]\n${outStr}`);
        }
    }
    return findings;
}

export function truncateText(text, maxLen, suffix = "characters") {
    const str = String(text || "");
    if (str.length <= maxLen) return str;
    return `${str.slice(0, maxLen)}\n... [truncated ${str.length - maxLen} ${suffix}]`;
}

export function normalizeSearchResults(results = []) {
    return results.map((r) => ({
        title: r.title || "",
        url: r.url || "",
        snippet: r.snippet || r.content || r.description || "",
        publishedDate: r.publishedDate || "",
    }));
}

export function sanitizeHttpHeaders(rawHeaders) {
    const headers = {};
    if (rawHeaders && typeof rawHeaders === "object") {
        for (const [k, v] of Object.entries(rawHeaders)) {
            if (
                !["host", "cookie", "authorization"].includes(k.toLowerCase())
            ) {
                headers[k] = String(v);
            }
        }
    }
    return headers;
}

export function buildRequestBody(method, body, headers) {
    if (!["POST", "PUT", "PATCH"].includes(method) || body === undefined)
        return undefined;
    const bodyStr = typeof body === "string" ? body : JSON.stringify(body);
    if (Buffer.byteLength(bodyStr, "utf8") > 200 * 1024) {
        throw new Error("Request body exceeds 200KB limit.");
    }
    if (!headers["Content-Type"] && !headers["content-type"]) {
        headers["Content-Type"] = "application/json";
    }
    return bodyStr;
}

export function formatReportContent(filename, format, content) {
    const rawFormat = String(format || "")
        .trim()
        .replace(/^\.+/, "")
        .toLowerCase();
    let textContent = String(content ?? "");
    if (rawFormat === "json" || String(filename).endsWith(".json")) {
        try {
            textContent = JSON.stringify(JSON.parse(textContent), null, 2);
        } catch {}
    }
    return { rawFormat, textContent };
}

export function buildSystemPrompt({ bot }) {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentDateStr = now.toLocaleDateString("en-US", {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
    });

    const parts = [
        `You are ${bot.name}, an autonomous AI agent on GreatBot executing user tasks with precision.

TEMPORAL ANCHOR (MANDATORY):
- Current Real-World Date: ${currentDateStr} (Year: ${currentYear}).
- You are operating live in ${currentYear}. Always treat ${currentYear} as the current year for searches, reports, and deliverables.`,
        bot.instructions ? `Custom Instructions:\n${bot.instructions}` : "",
        buildOperationalGuidelines(currentYear),
    ];

    return parts.filter(Boolean).join("\n\n");
}

export function buildSynthesisPrompt(userPromptContent, findingsText) {
    return findingsText
        ? `User Request:\n${userPromptContent}\n\nGathered Research & Tool Findings:\n${findingsText}\n\nDeliver a Comprehensive Markdown Report Answering The User Request With Analysis, Takeaways, And Citations. If a File Was Requested And Tools Are Available, Call generate_report.`
        : `User Request:\n${userPromptContent}\n\nProvide The Final Answer Summarizing The Completed Actions.`;
}

export const resolveTaskAbortError = (signal, err) => {
    const isCancelled = signal.aborted && signal.reason === "cancelled_by_user";
    const isTimeout = signal.aborted && signal.reason === "task_timeout";
    const errMsg = isCancelled
        ? "Task Was Cancelled By User."
        : isTimeout
          ? "Task Exceeded Maximum Execution Timeout."
          : err?.message || "Task Execution Failed.";
    return { errMsg, status: isCancelled ? "cancelled" : "failed" };
};

export const activeTaskControllers = new Map();

function getActiveTaskCountForUser(userId) {
    const prefix = `${String(userId)}:`;
    let count = 0;
    for (const key of activeTaskControllers.keys()) {
        if (key.startsWith(prefix)) count += 1;
    }
    return count;
}

export function hasTaskCapacity(userId) {
    return getActiveTaskCountForUser(userId) < MAX_CONCURRENT_TASKS_PER_USER;
}

export function cancelRunningTask(userId, taskId) {
    const controller = activeTaskControllers.get(
        `${String(userId)}:${String(taskId)}`,
    );
    if (!controller) return false;
    controller.abort("cancelled_by_user");
    return true;
}

export async function withTaskController(userId, taskId, fn) {
    const key = `${String(userId)}:${String(taskId)}`;
    const controller = new AbortController();
    activeTaskControllers.set(key, controller);
    const timeoutId = setTimeout(
        () => controller.abort("task_timeout"),
        TASK_TIMEOUT_MS,
    );
    try {
        return await fn(controller);
    } finally {
        clearTimeout(timeoutId);
        activeTaskControllers.delete(key);
    }
}

export function errorHandler(err, _req, res, _next) {
    if (err.name === "ValidationError") {
        return res
            .status(400)
            .json({ error: "Validation Failed. Please Check Your Inputs." });
    }
    if (err.name === "CastError") {
        return res.status(400).json({ error: "Invalid Resource Identifier." });
    }
    if (err.code === 11000) {
        return res
            .status(409)
            .json({ error: "A Record With This Value Already Exists." });
    }

    const status = err.statusCode || err.status || 500;
    const isServerErr = status >= 500;

    if (isServerErr && process.env.NODE_ENV !== "production") {
        console.error("[ServerError]", err.message);
    }

    res.status(status).json({
        error: isServerErr
            ? "An Unexpected Server Error Occurred."
            : err.message,
    });
}
