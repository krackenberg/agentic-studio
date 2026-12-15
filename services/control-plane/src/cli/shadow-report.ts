import { EvidenceStore } from "../store.ts";

// Usage: npm run shadow:report [-- <days> [owner/repo]]. Prints the shadow pilot's results as JSON.
const days = process.argv[2] ? Number(process.argv[2]) : undefined;
const since = days ? new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString() : undefined;
const store = new EvidenceStore();
console.log(JSON.stringify(store.shadowReport({ since, repository: process.argv[3] }), null, 2));
store.close();
