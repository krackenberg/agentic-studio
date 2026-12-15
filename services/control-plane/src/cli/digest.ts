import { EvidenceStore } from "../store.ts";

const store = new EvidenceStore();
const digest = store.weeklyDigest(Number(process.argv[2] ?? 7));
console.log(JSON.stringify(digest, null, 2));
store.close();
