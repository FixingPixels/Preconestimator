import { createBrowserRouter } from "react-router";
import { Layout } from "./components/Layout";
import { JobsPage } from "./pages/Jobs";
import { SystemPage } from "./pages/System";
import { LoginPage } from "./pages/Login";
import { NotFoundPage } from "./pages/NotFound";

export const router = createBrowserRouter([
  { path: "/login", Component: LoginPage },
  {
    path: "/",
    Component: Layout,
    children: [
      { index: true, Component: JobsPage },
      { path: "system", Component: SystemPage },
      { path: "*", Component: NotFoundPage },
    ],
  },
]);
