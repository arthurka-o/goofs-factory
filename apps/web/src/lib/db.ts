import { createDb } from "@goofs/db";
import { resolve } from "node:path";
import { env } from "./env";

export const db = createDb(resolve(process.cwd(), env.databasePath));
