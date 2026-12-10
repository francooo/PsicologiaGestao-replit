import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { queryClient } from "./lib/queryClient";
import { installCompanyGuard } from "./lib/company-guard";

// Every /api request carries the clinic this screen shows (see company-guard.ts)
installCompanyGuard(queryClient);

createRoot(document.getElementById("root")!).render(<App />);
