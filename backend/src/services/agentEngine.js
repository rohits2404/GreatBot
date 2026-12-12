import { generateText, stepCountIs } from "ai";
import {
    activeTaskControllers,
    buildSynthesisPrompt,
    buildSystemPrompt,
    collectToolFindings,
    FILE_INTENT_REGEX,
    getToolProgressLabel,
    MAX_TASK_STEPS,
    resolveTaskAbortError,
    withTaskController,
} from "../data/assets.js";
import { Task } from "../models/Task.js";
import { getLanguageModel } from "../config/aiProvider.js";
import { Bot } from "../models/Bot.js";
import { User } from "../models/User.js";
import { buildBotTools } from "./toolRegistry.js";

async function pushLatestTaskField(task, field, entry, limit) {
    if (task[field].length >= limit) task[field].shift();
    task[field].push(entry);
    await Task.updateOne(
        { _id: task._id },
        { $push: { [field]: { $each: [entry], $slice: -limit } } },
    );
}

function appendTaskLog(task, logEntry) {
    return pushLatestTaskField(
        task,
        "executionLogs",
        {
            timestamp: new Date(),
            type: logEntry.type,
            toolName: logEntry.toolName || "",
            message: String(logEntry.message || "").slice(0, 1000),
            details: String(logEntry.details || "").slice(0, 4000),
        },
        100,
    );
}

function logBrowserActivity(task, activity) {
    return pushLatestTaskField(
        task,
        "browserActivity",
        { timestamp: new Date(), ...activity },
        60,
    );
}

async function failTask(task, errorMsg, status = "failed") {
    const completedAt = new Date();
    const durationMs = task.startedAt
        ? completedAt.getTime() - task.startedAt.getTime()
        : 0;
    Object.assign(task, { status, error: errorMsg, completedAt, durationMs });
    await Task.updateOne(
        { _id: task._id },
        { $set: { status, error: errorMsg, completedAt, durationMs } },
    );
    await appendTaskLog(task, { type: status, message: errorMsg });
}

async function finalizeOutput({
    model,
    systemPrompt,
    userPromptContent,
    result,
    toolActivity,
    tools,
    signal,
    onStepLog,
}) {
    let finalContent = result.text || "";
    const wantsFile = FILE_INTENT_REGEX.test(userPromptContent);

    if (!finalContent && toolActivity.length > 0) {
        try {
            await onStepLog?.({
                type: "planning",
                message: "Synthesizing Findings And Formulating Response",
            });
            const findingsText = collectToolFindings(result.steps)
                .slice(-8)
                .join("\n\n")
                .slice(0, 14000);
            const synthesisPrompt = buildSynthesisPrompt(
                userPromptContent,
                findingsText,
            );

            const synthesisTools =
                wantsFile && tools.generate_report
                    ? { generate_report: tools.generate_report }
                    : undefined;
            const synthesisResult = await generateText({
                model,
                system: systemPrompt || undefined,
                messages: [{ role: "user", content: synthesisPrompt }],
                tools: synthesisTools,
                maxSteps: synthesisTools ? 2 : 1,
                temperature: 0.4,
                abortSignal: signal,
            });
            if (synthesisResult.text) finalContent = synthesisResult.text;
        } catch (err) {
            console.error("[AgentEngine] Final Synthesis Error:", err.message);
        }
    }

    if (
        (!finalContent ||
            finalContent === "Task Completed." ||
            finalContent.trim().length < 30) &&
        toolActivity.length > 0
    ) {
        const rawFindings = collectToolFindings(result.steps, 1200).slice(-6);
        if (rawFindings.length > 0) {
            finalContent = `## Research Summary\n\nBased On The ${toolActivity.length} Tool Executions During This Task, Here Are The Findings:\n\n${rawFindings.join("\n\n")}`;
        }
    }

    return finalContent || "Task Completed.";
}

async function runUnifiedAgentLoop({
    user,
    bot,
    systemPrompt = "",
    messages,
    signal,
    taskId = null,
    maxSteps = 20,
    onStepLog,
    onBrowserActivity,
}) {
    const model = getLanguageModel();
    const generatedFiles = [];
    const toolActivity = [];
    const ctx = {
        user,
        bot,
        taskId,
        signal,
        browserSession: null,
        generatedFiles,
        onBrowserActivity,
    };
    const tools = buildBotTools(ctx);

    try {
        await onStepLog?.({
            type: "planning",
            message: "Analyzing Task Instructions And Tools",
        });
        const result = await generateText({
            model,
            system: systemPrompt || undefined,
            messages,
            tools,
            temperature: 0.4,
            stopWhen: stepCountIs(maxSteps),
            abortSignal: signal,
            onStepFinish: async ({ text, toolCalls, toolResults }) => {
                if (toolCalls?.length) {
                    const resultsById = Object.fromEntries(
                        (toolResults || []).map((r) => [r.toolCallId, r]),
                    );
                    for (const tc of toolCalls) {
                        const callArgs = tc.input ?? tc.args ?? {};
                        const progressMsg = getToolProgressLabel(
                            tc.toolName,
                            callArgs,
                        );
                        const tr = resultsById[tc.toolCallId];
                        const errStr = tr?.isError
                            ? String(tr.output || "Tool failed")
                            : tr?.output?.error
                              ? String(tr.output.error)
                              : "";

                        await onStepLog?.({
                            type: errStr
                                ? "tool_error"
                                : tc.toolName === "generate_report"
                                  ? "generating_report"
                                  : "tool_started",
                            toolName: tc.toolName,
                            message: errStr
                                ? `${progressMsg} — Failed: ${errStr.slice(0, 200)}`
                                : progressMsg,
                            details: JSON.stringify(callArgs).slice(0, 1000),
                        });
                        toolActivity.push({
                            toolName: tc.toolName,
                            summary: progressMsg,
                        });
                    }
                } else if (text) {
                    await onStepLog?.({
                        type: "planning",
                        message: "Formulating Final Output",
                    });
                }
            },
        });

        const finalContent = await finalizeOutput({
            model,
            systemPrompt,
            userPromptContent: messages[messages.length - 1]?.content || "",
            result,
            toolActivity,
            tools,
            ctx,
            signal,
            onStepLog,
        });

        return {
            status: "completed",
            finalContent,
            generatedFiles,
            toolActivity,
        };
    } finally {
        const session =
            ctx.browserSession ||
            (await ctx.browserSessionPromise?.catch(() => null));
        await session?.close();
    }
}

async function completeTask(task, result) {
    if (result.generatedFiles?.length)
        task.generatedFiles.push(...result.generatedFiles);

    const completedAt = new Date();
    const durationMs = task.startedAt
        ? completedAt.getTime() - task.startedAt.getTime()
        : 0;
    Object.assign(task, {
        status: "completed",
        finalResult: result.finalContent,
        completedAt,
        durationMs,
    });

    await Task.updateOne(
        { _id: task._id },
        {
            $set: {
                status: "completed",
                finalResult: result.finalContent,
                completedAt,
                durationMs,
                generatedFiles: task.generatedFiles,
            },
        },
    );
    await appendTaskLog(task, {
        type: "completed",
        message: "Task Completed Successfully",
    });
}

export async function startTaskExecution(taskId, userId) {
    if (activeTaskControllers.has(`${String(userId)}:${String(taskId)}`))
        return;

    await withTaskController(userId, taskId, async (controller) => {
        try {
            const task = await Task.findOne({ _id: taskId, userId });
            if (!task) return;

            const [bot, user] = await Promise.all([
                Bot.findOne({ _id: task.botId, userId }),
                User.findById(userId),
            ]);
            if (!bot || !user) {
                await failTask(task, "Assigned Bot Or User Not Found.");
                return;
            }

            Object.assign(task, {
                status: "running",
                startedAt: new Date(),
                error: "",
            });
            await task.save();
            await appendTaskLog(task, {
                type: "understanding",
                message: "Understanding Task And Loading Bot Context",
            });

            const systemPrompt = buildSystemPrompt({ bot });
            const result = await runUnifiedAgentLoop({
                user,
                bot,
                systemPrompt,
                messages: [
                    {
                        role: "user",
                        content: `Task Title: ${task.title}\n\nInstructions:\n${task.description}`,
                    },
                ],
                signal: controller.signal,
                taskId: task._id,
                maxSteps: MAX_TASK_STEPS,
                onStepLog: (log) => appendTaskLog(task, log),
                onBrowserActivity: (act) => logBrowserActivity(task, act),
            });

            await completeTask(task, result);
        } catch (err) {
            const task = await Task.findOne({ _id: taskId, userId }).catch(
                () => null,
            );
            if (!task) return;
            const { errMsg, status } = resolveTaskAbortError(
                controller.signal,
                err,
            );
            await failTask(task, errMsg, status);
        }
    });
}

export async function runAIChat({ user, bot, chatSession, userMessage }) {
    const history = (chatSession.messages || [])
        .slice(-10)
        .map((m) => ({ role: m.role, content: m.content }));
    history.push({ role: "user", content: userMessage });

    const systemPrompt = await buildSystemPrompt({ bot });
    const result = await runUnifiedAgentLoop({
        user,
        bot,
        systemPrompt,
        messages: history,
        maxSteps: 10,
    });

    return {
        content: result.finalContent,
        toolCalls: result.toolActivity || [],
        generatedFiles: result.generatedFiles || [],
    };
}
