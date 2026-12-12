import { Bot } from "../models/Bot.js";
import { Task } from "../models/Task.js";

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
