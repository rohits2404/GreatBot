import jwt from "jsonwebtoken";
import { User } from "../models/User.js";

export async function requireAuth(req, res, next) {
    try {
        const token = req.cookies?.token;
        if (!token) {
            return res.status(401).json({ error: "Authentication Required" });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const user = await User.findById(decoded.userId)
            .select("-passwordHash")
            .lean();

        if (!user) {
            return res.status(401).json({ error: "User Not Found" });
        }

        req.user = user;
        next();
    } catch {
        return res.status(401).json({ error: "Invalid Or Expired Token" });
    }
}
