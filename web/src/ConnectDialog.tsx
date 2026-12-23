import { useState } from "react";
import { api } from "./api";
import { Dialog } from "./ui";

export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const settings = JSON.stringify({ mcpServers: { twiggy: { url: `${location.origin}/mcp`, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);
  return (
    <Dialog title="Order from another assistant" onClose={onClose}>
      <p>Twiggy works in any assistant that supports MCP, such as Cursor or Claude Desktop. Your diet, allergens and confirmation rules apply there too.</p>
      {token ? (
        <>
          <p>Add this to the assistant's MCP settings. The token is shown once and lasts 90 days. Anyone who has it can order as you.</p>
          <pre>{settings}</pre>
          <button className="primary" onClick={() => void navigator.clipboard.writeText(settings)}>Copy settings</button>
        </>
      ) : <button className="primary" onClick={() => api<{ token: string }>("/mcp-token", {}).then((r) => setToken(r.token), (e: Error) => setError(e.message))}>Create a token</button>}
      {error && <p className="error" role="alert">{error}</p>}
    </Dialog>
  );
}
