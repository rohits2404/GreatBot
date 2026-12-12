import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { getDashboardStats } from "../controllers/taskController.js";

const taskRouter = Router();

taskRouter.use(requireAuth);

taskRouter.get("/dashboard", getDashboardStats);

export default taskRouter;
