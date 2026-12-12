import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import "dotenv/config";

import { errorHandler } from "./data/assets.js";

import authRouter from "./routes/authRoutes.js";
import taskRouter from "./routes/taskRoutes.js";
import botRouter from "./routes/botRoutes.js";
import chatRouter from "./routes/chatRoutes.js";
import fileRouter from "./routes/fileRoutes.js";

import { connectDB } from "./config/db.js";

const app = express();

app.set("trust proxy", 1);

app.use(cors({ origin: process.env.CLIENT_URL, credentials: true }));
app.use(cookieParser());
app.use(express.json());

app.get("/", (_req, res) => res.send("Server Is Live"));

app.use("/api/auth", authRouter);
app.use("/api/tasks", taskRouter);
app.use("/api/bots", botRouter);
app.use("/api/chat", chatRouter);
app.use("/api/files", fileRouter);

app.use(errorHandler);

connectDB();

const port = process.env.PORT || 3000;

app.listen(port, () => {
    console.log(`Server Running At http://localhost:${port}`);
});
