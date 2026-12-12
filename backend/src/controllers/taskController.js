import {
    ACTIVE_TASK_STATUSES,
    cancelRunningTask,
    hasTaskCapacity,
    MAX_CONCURRENT_TASKS_PER_USER,
} from "../data/assets.js";
import { Bot } from "../models/Bot.js";
import { FileRecord } from "../models/FileRecord.js";
import { Task } from "../models/Task.js";
import { startTaskExecution } from "../services/agentEngine.js";

export async function getDashboardStats(req, res) {
    const userId = req.user._id;

    const [totalBots, statusCounts, recentBots, activeBots, recentTasks] =
        await Promise.all([
            Bot.countDocuments({ userId }),
            Task.aggregate([
                { $match: { userId } },
                { $group: { _id: "$status", count: { $sum: 1 } } },
            ]),
            Bot.find({ userId }).sort({ createdAt: -1 }).limit(4).lean(),
            Bot.find({ userId }).select("_id name avatar model").lean(),
            Task.find({ userId })
                .sort({ createdAt: -1 })
                .limit(6)
                .select("-executionLogs -browserActivity")
                .populate("botId", "name avatar model")
                .lean(),
        ]);

    const counts = Object.fromEntries(
        statusCounts.map((r) => [r._id, r.count]),
    );

    res.json({
        stats: {
            totalBots,
            tasksCompleted: counts.completed || 0,
            tasksRunning: counts.running || 0,
            failedTasks: counts.failed || 0,
            totalTasks: Object.values(counts).reduce((a, b) => a + b, 0),
        },
        recentBots,
        activeBots,
        recentTasks,
    });
}

export async function listTasks(req, res) {
    const filter = { userId: req.user._id };
    const { status } = req.query;
    if (status && status !== "all") {
        filter.status =
            status === "running" ? { $in: ACTIVE_TASK_STATUSES } : status;
    }

    const tasks = await Task.find(filter)
        .sort({ createdAt: -1 })
        .limit(100)
        .select("-executionLogs -browserActivity")
        .populate("botId", "name avatar model");

    res.json({ tasks });
}

export async function getTask(req, res) {
    const task = await Task.findOne({
        _id: req.params.id,
        userId: req.user._id,
    })
        .populate("botId", "name avatar model enabledTools")
        .lean();
    if (!task) return res.status(404).json({ error: "Task Not Found." });
    res.json({ task });
}

export async function createTask(req, res) {
    const { botId, title, description } = req.body;

    if (!botId || !description)
        return res
            .status(400)
            .json({ error: "Bot And Task Instructions Are Required." });

    const bot = await Bot.findOne({ _id: botId, userId: req.user._id });
    if (!bot) return res.status(404).json({ error: "Selected Bot Not Found." });

    if (!hasTaskCapacity(req.user._id)) {
        return res.status(429).json({
            error: `Concurrent Task Limit (${MAX_CONCURRENT_TASKS_PER_USER}) Reached. Wait For a Running Task To Finish.`,
        });
    }

    const task = await Task.create({
        userId: req.user._id,
        botId: bot._id,
        title: title || description.slice(0, 70),
        description,
        status: "pending",
        executionLogs: [
            {
                timestamp: new Date(),
                type: "created",
                message: `Task Created And Assigned To ${bot.name}`,
            },
        ],
    });

    setImmediate(() =>
        startTaskExecution(task._id, req.user._id).catch(() => {}),
    );
    const populated = await Task.findById(task._id)
        .populate("botId", "name avatar model")
        .lean();

    res.status(201).json({ task: populated });
}

export async function cancelTask(req, res) {
    const task = await Task.findOne({
        _id: req.params.id,
        userId: req.user._id,
    });
    if (!task) return res.status(404).json({ error: "Task Not Found." });

    if (!ACTIVE_TASK_STATUSES.includes(task.status)) {
        return res
            .status(400)
            .json({ error: "Only Active Tasks Can Be Cancelled." });
    }

    if (!cancelRunningTask(req.user._id, task._id)) {
        task.status = "cancelled";
        task.completedAt = new Date();
        task.executionLogs.push({
            timestamp: new Date(),
            type: "cancelled",
            message: "Task Cancelled By User.",
        });

        await task.save();
    }
    res.json({ ok: true, status: "cancelled" });
}

export async function retryTask(req, res) {
    const oldTask = await Task.findOne({
        _id: req.params.id,
        userId: req.user._id,
    });
    if (!oldTask) return res.status(404).json({ error: "Task Not Found." });

    if (!hasTaskCapacity(req.user._id)) {
        return res.status(429).json({
            error: `Concurrent Task Limit (${MAX_CONCURRENT_TASKS_PER_USER}) Reached.`,
        });
    }

    Object.assign(oldTask, {
        status: "pending",
        error: "",
        finalResult: "",
        startedAt: null,
        completedAt: null,
        durationMs: 0,
    });

    oldTask.executionLogs.push({
        timestamp: new Date(),
        type: "created",
        message: "Task Retried By User",
    });
    await oldTask.save();

    setImmediate(() =>
        startTaskExecution(oldTask._id, req.user._id).catch(() => {}),
    );
    res.json({ task: oldTask });
}

export async function deleteTask(req, res) {
    const task = await Task.findOne({
        _id: req.params.id,
        userId: req.user._id,
    });
    if (!task) return res.status(404).json({ error: "Task Not Found." });

    if (task.status === "running") cancelRunningTask(req.user._id, task._id);

    await Promise.all([
        FileRecord.deleteMany({ taskId: task._id, userId: req.user._id }),
        Task.deleteOne({ _id: task._id }),
    ]);

    res.json({ ok: true });
}
