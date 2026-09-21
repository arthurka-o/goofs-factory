import { buildTriagePrompt } from "@goofs/codegen";
const desc = process.argv[2] ?? "A randomly chosen viewer gets their name on stream and their messages spoken.";
const platforms = (process.argv[3] ?? "twitch").split(",") as ("twitch" | "none")[];
const plats = platforms.filter((p) => p !== "none");
console.log(buildTriagePrompt(desc, plats));
