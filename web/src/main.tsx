import "@fontsource/baloo-2/600.css";
import "@fontsource/baloo-2/700.css";
import "@fontsource/hind/400.css";
import "@fontsource/hind/500.css";
import "@fontsource/hind/600.css";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { GroupPage } from "./GroupPage";

const group = /^\/g\/([\w-]+)$/.exec(location.pathname)?.[1];
createRoot(document.getElementById("root")!).render(<StrictMode>{group ? <GroupPage code={group} /> : <App />}</StrictMode>);
