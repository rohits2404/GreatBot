import { Route, Routes } from "react-router-dom";
import { Toaster } from "react-hot-toast";
import { AuthProvider } from "./context/AuthContext";
import LoginPage from "./pages/LoginPage";
import { ProtectedRoute } from "./components/layout/ProtectedRoute";
import DashboardPage from "./pages/DashboardPage";
import React from "react";

const App = () => {
    return (
        <AuthProvider>
            <Toaster
                position="bottom-right"
                toastOptions={{
                    style: {
                        fontSize: "13px",
                        borderRadius: "10px",
                        background: "#18181b",
                        color: "#f4f4f5",
                        border: "1px solid #27272a",
                    },
                }}
            />
            <Routes>
                <Route path="/login" element={<LoginPage mode="login" />} />
                <Route element={<ProtectedRoute />}>
                    <Route path="/" element={<DashboardPage />} />
                </Route>
            </Routes>
        </AuthProvider>
    );
};

export default App;
