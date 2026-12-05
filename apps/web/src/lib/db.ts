import { createDb } from "@goofs/db";
import { env } from "./env";

export const db = createDb(env.databasePath);
