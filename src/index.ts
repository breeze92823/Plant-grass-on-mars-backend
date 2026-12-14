import { listen } from "@colyseus/tools";

import app from "./app.config.js";
import { connectDb } from "./db.js";
import { installEvents } from "./events.js";
import { installRoomReporter } from "./legion-room-reporter.js";
import { installReporter } from "./reporting.js";
import { declareRibbons } from "./ribbons.js";

// Player-progress persistence (src/db.ts) connects before the room accepts
// players; connectDb() itself never throws or hangs (degrades to "no persistence").
await connectDb();

// Listens on PORT (or 2567).
await listen(app);

// Boxity reporting: all of these do nothing outside Boxity hosting.
installRoomReporter();
installReporter();
void declareRibbons();
void installEvents();
