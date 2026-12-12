import mongoose from "mongoose";

export const connectDB = async () => {
    const mongodbUri = process.env.MONGODB_URI;
    if (!mongodbUri) {
        console.error("MONGODB_URI Is Not Defined In Environment Variables.");
        process.exit(1);
    }
    try {
        mongoose.connection.on("connected", () => {
            console.log("MongoDB Connected");
        });
        await mongoose.connect(mongodbUri);
    } catch (error) {
        console.error("Failed To Connect To MongoDB:", error?.message || error);
        process.exit(1);
    }
};
