import { eq } from "drizzle-orm";
import type { Db } from "./client";
import { goofDefinitions, goofInstances, type GoofDefinitionRow, type GoofInstanceRow } from "./schema";

export function instanceById(db: Db, id: string): GoofInstanceRow | undefined {
  return db.select().from(goofInstances).where(eq(goofInstances.id, id)).get();
}

export function definitionById(db: Db, id: string): GoofDefinitionRow | undefined {
  return db.select().from(goofDefinitions).where(eq(goofDefinitions.id, id)).get();
}
