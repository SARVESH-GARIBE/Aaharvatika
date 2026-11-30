import { createApp } from "./app.js";

const DEFAULT_PORT = 4000;

function readPort(value: string | undefined): number {
  if (value === undefined || value === "") return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT "${value}": expected an integer between 1 and 65535`);
  }
  return port;
}

const port = readPort(process.env.PORT);
const app = createApp();

app.listen(port, (error?: Error) => {
  if (error) {
    console.error("Failed to start server:", error.message);
    process.exit(1);
  }
  console.log(`Aaharvatika backend listening on http://localhost:${port}`);
});
