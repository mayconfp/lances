import http from "node:http";
import { createApp } from "./app.js";
import { config, validateCriticalSecrets } from "./config.js";
import { assertLimitedDatabaseRole } from "./db/role-check.js";
import { startPeriodicCleanupTask } from "./core/cleanup.js";
import { createDefaultContainer } from "./core/container.js";
import { startAuctionEngine } from "./services/auction-engine.service.js";
import { startTelegramBot } from "./services/telegram.service.js";

validateCriticalSecrets();
await assertLimitedDatabaseRole();

const container = createDefaultContainer();
const app = createApp(container);
const server = http.createServer(app);

container.ws.attach(server);
const stopEngine = startAuctionEngine();
const stopCleanup = startPeriodicCleanupTask(container.db);
const stopTelegram = startTelegramBot();

server.listen(config.port, config.host, () => {
  console.log(`[api] Lance Pro server listening on http://${config.host}:${config.port}`);
});

async function shutdown() {
  stopEngine();
  stopCleanup();
  stopTelegram();
  server.close();
  await container.db.end();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
